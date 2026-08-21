import Foundation

struct IOSNativeCoreFailure {
  let status: Int32
}

enum IOSCorePlaintextResult {
  case ready(IOSNativeSecret)
  case failed(IOSNativeCoreFailure)
}

enum IOSCorePublicBytesResult {
  case ready(Data)
  case failed(IOSNativeCoreFailure)
}

enum IOSCoreNativeBytesResult {
  case ready(IOSNativeSecret)
  case failed(IOSNativeCoreFailure)
}

enum IOSCoreRecoveryResult {
  case ready(IOSNativeSecret)
  case failed(IOSNativeCoreFailure)
}

enum IOSWeb3KeystoreFailure: Equatable {
  case malformed
  case resourceLimit
  case unsupported
  case authenticationFailed
  case native(Int32)
}

enum IOSWeb3KeystoreImportResult {
  case ready(plaintext: IOSNativeSecret, address: Data)
  case failed(IOSWeb3KeystoreFailure)
}

/** A one-shot manually allocated native buffer that is wiped before deallocation. */
final class IOSNativeSecret: @unchecked Sendable {
  private var storage: UnsafeMutableRawBufferPointer?
  private(set) var length: Int

  init(capacity: Int, length: Int) {
    precondition(capacity > 0 && length > 0 && length <= capacity)
    storage = UnsafeMutableRawBufferPointer.allocate(
      byteCount: capacity,
      alignment: MemoryLayout<UInt64>.alignment
    )
    storage?.initializeMemory(as: UInt8.self, repeating: 0)
    self.length = length
  }

  deinit {
    close()
  }

  func consume<T>(_ operation: (UnsafeMutableRawBufferPointer) -> T) -> T {
    guard let storage else { preconditionFailure("native secret is already closed") }
    let view = UnsafeMutableRawBufferPointer(start: storage.baseAddress, count: length)
    defer { close() }
    return operation(view)
  }

  func close() {
    guard let storage else { return }
    self.storage = nil
    if let address = storage.baseAddress {
      let status = wren_core_wipe_secret_buffer(
        address.assumingMemoryBound(to: UInt8.self),
        storage.count
      )
      if status != 0 {
        storage.initializeMemory(as: UInt8.self, repeating: 0)
      }
    }
    storage.deallocate()
  }

  /// Returns a second caller-owned native allocation for an operation that
  /// consumes its plaintext argument. The onboarding coordinator uses this to
  /// derive public metadata without ever retaining the original plaintext in a
  /// Swift collection.
  func duplicate() -> IOSNativeSecret {
    guard let storage else { preconditionFailure("native secret is already closed") }
    let copy = IOSNativeSecret(capacity: storage.count, length: length)
    copy.withMutableStorage { destination in
      destination.copyMemory(from: UnsafeRawBufferPointer(start: storage.baseAddress, count: length))
    }
    return copy
  }

  func withUnsafeBytes<T>(_ operation: (UnsafeRawBufferPointer) -> T) -> T {
    guard let storage else { preconditionFailure("native buffer is already closed") }
    return operation(UnsafeRawBufferPointer(start: storage.baseAddress, count: length))
  }

  /// Copies decrypted plaintext into a second short-lived native allocation for
  /// a consuming core operation. The caller must consume the returned secret.
  static func duplicate(from plaintext: UnsafeRawBufferPointer) -> IOSNativeSecret {
    guard plaintext.count > 0, let source = plaintext.baseAddress else {
      preconditionFailure("cannot duplicate an empty native secret")
    }
    let copy = IOSNativeSecret(capacity: plaintext.count, length: plaintext.count)
    copy.withMutableStorage { destination in
      destination.copyMemory(from: UnsafeRawBufferPointer(start: source, count: plaintext.count))
    }
    return copy
  }

  func withMutableStorage<T>(
    _ operation: (UnsafeMutableRawBufferPointer) -> T
  ) -> T {
    guard let storage else { preconditionFailure("native secret is already closed") }
    return operation(storage)
  }

  fileprivate func setLength(_ length: Int) {
    guard let storage, length > 0, length <= storage.count else {
      preconditionFailure("invalid native secret length")
    }
    self.length = length
  }
}

/** Exact-capacity native access to Rust secret operations for native-owned views only. */
enum IOSVaultSecretOperations {
  static func importWeb3Keystore(
    keystore: IOSNativeSecret,
    password: IOSNativeSecret
  ) -> IOSWeb3KeystoreImportResult {
    guard keystore.length <= maxWeb3KeystoreLength,
      password.length <= maxWeb3KeystorePasswordLength
    else {
      keystore.close()
      password.close()
      return .failed(.resourceLimit)
    }
    let plaintext = IOSNativeSecret(capacity: plaintextLength, length: plaintextLength)
    var address = Data(count: evmAddressLength)
    let status = keystore.consume { keystoreBytes in
      password.consume { passwordBytes in
        plaintext.withMutableStorage { plaintextOutput in
          address.withUnsafeMutableBytes { addressOutput in
            wren_vault_import_web3_keystore_v3(
              keystoreBytes.uint8BaseAddress,
              keystoreBytes.count,
              passwordBytes.uint8BaseAddress,
              passwordBytes.count,
              plaintextOutput.uint8BaseAddress,
              plaintextOutput.count,
              addressOutput.uint8BaseAddress,
              addressOutput.count
            )
          }
        }
      }
    }
    guard status == coreOK else {
      plaintext.close()
      address.resetBytes(in: 0..<address.count)
      address.removeAll(keepingCapacity: false)
      return .failed(web3Failure(status))
    }
    return .ready(plaintext: plaintext, address: address)
  }

  static func generatePrivateKey() -> IOSCoreNativeBytesResult {
    let privateKey = IOSNativeSecret(capacity: privateKeyLength, length: privateKeyLength)
    let status = privateKey.withMutableStorage { output in
      wren_vault_generate_private_key(
        output.uint8BaseAddress,
        output.count
      )
    }
    guard status == coreOK else {
      privateKey.close()
      return .failed(IOSNativeCoreFailure(status: status))
    }
    return .ready(privateKey)
  }

  static func generateMnemonic(wordCount: Int) -> IOSCorePlaintextResult {
    let plaintext = IOSNativeSecret(capacity: plaintextLength, length: plaintextLength)
    let status: Int32
    if wordCount == 12 || wordCount == 24 {
      status = plaintext.withMutableStorage { output in
        wren_vault_generate_mnemonic(
          UInt32(wordCount),
          output.uint8BaseAddress,
          output.count
        )
      }
    } else {
      status = invalidArgument
    }
    return plaintextResult(status: status, plaintext: plaintext)
  }

  static func encodeMnemonic(
    phrase: UnsafeMutableRawBufferPointer
  ) -> IOSCorePlaintextResult {
    defer { wipe(phrase) }
    let plaintext = IOSNativeSecret(capacity: plaintextLength, length: plaintextLength)
    let status = plaintext.withMutableStorage { output in
      wren_vault_encode_mnemonic(
        phrase.uint8BaseAddress,
        phrase.count,
        output.uint8BaseAddress,
        output.count
      )
    }
    return plaintextResult(status: status, plaintext: plaintext)
  }

  static func encodePrivateKey(
    privateKey: UnsafeMutableRawBufferPointer
  ) -> IOSCorePlaintextResult {
    defer { wipe(privateKey) }
    let plaintext = IOSNativeSecret(capacity: plaintextLength, length: plaintextLength)
    let status = plaintext.withMutableStorage { output in
      wren_vault_encode_private_key(
        privateKey.uint8BaseAddress,
        privateKey.count,
        output.uint8BaseAddress,
        output.count
      )
    }
    return plaintextResult(status: status, plaintext: plaintext)
  }

  static func deriveEvmAddress(
    plaintext: UnsafeMutableRawBufferPointer,
    path: UnsafeRawBufferPointer
  ) -> IOSCorePublicBytesResult {
    var address = Data(count: evmAddressLength)
    let status = address.withUnsafeMutableBytes { output in
      wren_vault_derive_evm_address(
        plaintext.uint8BaseAddress,
        plaintext.count,
        path.uint8BaseAddress,
        path.count,
        output.uint8BaseAddress,
        output.count
      )
    }
    guard status == coreOK else {
      address.resetBytes(in: 0..<address.count)
      return .failed(IOSNativeCoreFailure(status: status))
    }
    return .ready(address)
  }

  static func signEvmDigest(
    plaintext: UnsafeMutableRawBufferPointer,
    path: UnsafeRawBufferPointer,
    digest: UnsafeRawBufferPointer
  ) -> IOSCorePublicBytesResult {
    var signature = Data(count: evmSignatureLength)
    let status = signature.withUnsafeMutableBytes { output in
      wren_vault_sign_evm_digest(
        plaintext.uint8BaseAddress,
        plaintext.count,
        path.uint8BaseAddress,
        path.count,
        digest.uint8BaseAddress,
        digest.count,
        output.uint8BaseAddress,
        output.count
      )
    }
    guard status == coreOK else {
      signature.resetBytes(in: 0..<signature.count)
      return .failed(IOSNativeCoreFailure(status: status))
    }
    return .ready(signature)
  }

  /// Signing-flow variant whose bytes remain in one explicitly wiped native
  /// allocation until the controller formats the terminal RPC signature.
  static func signEvmDigestNative(
    plaintext: UnsafeMutableRawBufferPointer,
    path: UnsafeRawBufferPointer,
    digest: UnsafeRawBufferPointer
  ) -> IOSCoreNativeBytesResult {
    let signature = IOSNativeSecret(capacity: evmSignatureLength, length: evmSignatureLength)
    let status = signature.withMutableStorage { output in
      wren_vault_sign_evm_digest(
        plaintext.uint8BaseAddress,
        plaintext.count,
        path.uint8BaseAddress,
        path.count,
        digest.uint8BaseAddress,
        digest.count,
        output.uint8BaseAddress,
        output.count
      )
    }
    guard status == coreOK else {
      signature.close()
      return .failed(IOSNativeCoreFailure(status: status))
    }
    return .ready(signature)
  }

  static func personalSignDigest(
    message: UnsafeRawBufferPointer
  ) -> IOSCorePublicBytesResult {
    guard message.count <= maxPersonalSignMessageLength else {
      return .failed(IOSNativeCoreFailure(status: invalidArgument))
    }
    var digest = Data(count: evmDigestLength)
    let status = digest.withUnsafeMutableBytes { output in
      wren_personal_sign_digest(
        message.uint8BaseAddress,
        message.count,
        output.uint8BaseAddress,
        output.count
      )
    }
    guard status == coreOK else {
      digest.resetBytes(in: 0..<digest.count)
      return .failed(IOSNativeCoreFailure(status: status))
    }
    return .ready(digest)
  }

  static func recoverEvmAddress(
    digest: UnsafeRawBufferPointer,
    signature: UnsafeRawBufferPointer
  ) -> IOSCorePublicBytesResult {
    var address = Data(count: evmAddressLength)
    let status = address.withUnsafeMutableBytes { output in
      wren_evm_recover_address(
        digest.uint8BaseAddress,
        digest.count,
        signature.uint8BaseAddress,
        signature.count,
        output.uint8BaseAddress,
        output.count
      )
    }
    guard status == coreOK else {
      address.resetBytes(in: 0..<address.count)
      return .failed(IOSNativeCoreFailure(status: status))
    }
    return .ready(address)
  }

  static func exportMnemonic(
    plaintext: UnsafeMutableRawBufferPointer
  ) -> IOSCoreRecoveryResult {
    let phrase = IOSNativeSecret(capacity: maxMnemonicLength, length: maxMnemonicLength)
    var written = 0
    let status = phrase.withMutableStorage { output in
      wren_vault_export_mnemonic(
        plaintext.uint8BaseAddress,
        plaintext.count,
        output.uint8BaseAddress,
        output.count,
        &written
      )
    }
    guard status == coreOK, written > 0, written <= maxMnemonicLength else {
      phrase.close()
      return .failed(
        IOSNativeCoreFailure(status: status == coreOK ? invalidArgument : status)
      )
    }
    phrase.setLength(written)
    return .ready(phrase)
  }

  static func exportPrivateKey(
    plaintext: UnsafeMutableRawBufferPointer
  ) -> IOSCoreRecoveryResult {
    let privateKey = IOSNativeSecret(capacity: privateKeyLength, length: privateKeyLength)
    let status = privateKey.withMutableStorage { output in
      wren_vault_export_private_key(
        plaintext.uint8BaseAddress,
        plaintext.count,
        output.uint8BaseAddress,
        output.count
      )
    }
    guard status == coreOK else {
      privateKey.close()
      return .failed(IOSNativeCoreFailure(status: status))
    }
    return .ready(privateKey)
  }

  private static func plaintextResult(
    status: Int32,
    plaintext: IOSNativeSecret
  ) -> IOSCorePlaintextResult {
    guard status == coreOK else {
      plaintext.close()
      return .failed(IOSNativeCoreFailure(status: status))
    }
    return .ready(plaintext)
  }

  private static func wipe(_ secret: UnsafeMutableRawBufferPointer) {
    guard let address = secret.baseAddress, secret.count > 0 else { return }
    let status = wren_core_wipe_secret_buffer(
      address.assumingMemoryBound(to: UInt8.self),
      secret.count
    )
    if status != coreOK {
      secret.initializeMemory(as: UInt8.self, repeating: 0)
    }
  }

  private static func web3Failure(_ status: Int32) -> IOSWeb3KeystoreFailure {
    switch status {
    case 122: return .malformed
    case 123: return .resourceLimit
    case 124: return .unsupported
    case 125: return .authenticationFailed
    default: return .native(status)
    }
  }

  private static let coreOK: Int32 = 0
  private static let invalidArgument: Int32 = 1
  private static let plaintextLength = 64
  private static let privateKeyLength = 32
  private static let evmAddressLength = 20
  private static let evmDigestLength = 32
  private static let evmSignatureLength = 65
  private static let maxPersonalSignMessageLength = 8_192
  private static let maxMnemonicLength = 256
  private static let maxWeb3KeystoreLength = 65_536
  private static let maxWeb3KeystorePasswordLength = 1_024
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
