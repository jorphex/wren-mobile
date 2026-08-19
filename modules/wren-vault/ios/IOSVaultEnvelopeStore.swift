import Foundation

enum IOSVaultStorageFailure {
  case invalidVaultId
  case invalidEnvelope
  case existingEnvelope
  case ioFailure
}

enum IOSVaultEnvelopeRead {
  case found(Data)
  case missing
  case failed(IOSVaultStorageFailure)
}

enum IOSVaultEnvelopeWrite {
  case stored
  case failed(IOSVaultStorageFailure)
}

enum IOSVaultEnvelopeDeletion {
  case deleted
  case missing
  case failed(IOSVaultStorageFailure)
}

struct IOSVaultEnvelopeInventoryReport {
  /// Only complete canonical finals may be opened or recovered.
  let readableVaultIds: Set<String>
  /// Finals and deterministic stages, including partial stages, prove that a
  /// Keychain key is not key-only and must therefore be preserved.
  let artifactVaultIds: Set<String>
}

enum IOSVaultEnvelopeInventory {
  case listed(IOSVaultEnvelopeInventoryReport)
  case failed(IOSVaultStorageFailure)
}

/// Backup-excluded persistence for encrypted envelopes only. Each write uses a
/// deterministic, vault-bound stage file so reconciliation can inventory all
/// owned durable artifacts without trusting Foundation's opaque atomic names.
final class IOSVaultEnvelopeStore {
  private let fileManager: FileManager
  private let directory: URL
  private let monitor = NSLock()

  init(fileManager: FileManager = .default) throws {
    let applicationSupport = try fileManager.url(
      for: .applicationSupportDirectory,
      in: .userDomainMask,
      appropriateFor: nil,
      create: true
    )
    try self.init(
      fileManager: fileManager,
      directory: applicationSupport.appendingPathComponent("wren-vaults", isDirectory: true)
    )
  }

  /// Internal test seam. Production continues to resolve its app-private
  /// Application Support directory through `init(fileManager:)` above.
  init(fileManager: FileManager = .default, directory: URL) throws {
    self.fileManager = fileManager
    self.directory = directory
    try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var protectedDirectory = directory
    try protectedDirectory.setResourceValues(values)
  }

  func read(vaultId: String) -> IOSVaultEnvelopeRead {
    withLock {
      guard let url = resolve(vaultId: vaultId) else {
        return .failed(.invalidVaultId)
      }
      guard fileManager.fileExists(atPath: url.path) else {
        return .missing
      }
      do {
        let envelope = try Data(contentsOf: url, options: .mappedIfSafe)
        guard envelope.count == Self.envelopeLength,
          Self.matchesVaultId(envelope: envelope, expectedVaultId: vaultId)
        else {
          return .failed(.invalidEnvelope)
        }
        return .found(envelope)
      } catch {
        return .failed(.ioFailure)
      }
    }
  }

  func write(vaultId: String, envelope: Data) -> IOSVaultEnvelopeWrite {
    withLock {
      guard let finalURL = resolve(vaultId: vaultId),
        let stageURL = resolveStage(vaultId: vaultId)
      else {
        return .failed(.invalidVaultId)
      }
      guard envelope.count == Self.envelopeLength,
        Self.matchesVaultId(envelope: envelope, expectedVaultId: vaultId)
      else {
        return .failed(.invalidEnvelope)
      }
      // Creation never replaces an existing final, even if that final is
      // malformed. The coordinator will report the collision as storage
      // failure instead of risking a silent replacement.
      guard !fileManager.fileExists(atPath: finalURL.path) else {
        return .failed(.existingEnvelope)
      }
      // A deterministic stage is itself an attributable durable artifact.
      // Never remove or reuse one during a new create attempt.
      guard !fileManager.fileExists(atPath: stageURL.path) else {
        return .failed(.existingEnvelope)
      }
      do {
        // A partial direct write can only affect this deterministic, owned
        // stage. Do not use Data.write(.atomic)'s unowned auxiliary file.
        try envelope.write(to: stageURL, options: [.completeFileProtection])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var protectedStageURL = stageURL
        try protectedStageURL.setResourceValues(values)
        try synchronizeAndClose(stageURL)
        // Same-directory rename is the final fallible operation. If another
        // writer creates a final before this point, leave all attributable
        // artifacts untouched rather than overwriting or deleting either.
        guard !fileManager.fileExists(atPath: finalURL.path) else {
          return .failed(.existingEnvelope)
        }
        try fileManager.moveItem(at: stageURL, to: finalURL)
        return .stored
      } catch {
        // Deliberately retain a failed stage: it remains attributable to this
        // vault and `cleanup` removes envelope artifacts before its key.
        return .failed(.ioFailure)
      }
    }
  }

  func count() -> Int {
    withLock {
      let urls = (try? fileManager.contentsOfDirectory(
        at: directory,
        includingPropertiesForKeys: [.isRegularFileKey],
        options: [.skipsHiddenFiles]
      )) ?? []
      return urls.count { url in
        let name = url.lastPathComponent
        return name.hasSuffix(Self.fileSuffix)
          && Self.isValidVaultId(String(name.dropLast(Self.fileSuffix.count)))
      }
    }
  }

  /// Lists all deterministic Wren artifacts and the subset of readable final
  /// records. A partial stage remains attributable but never readable; any
  /// malformed Wren filename, file shape, or final aborts inventory so cleanup
  /// decisions are never made from a partial view of durable state.
  func listVaultIds() -> IOSVaultEnvelopeInventory {
    withLock {
      let urls: [URL]
      do {
        urls = try fileManager.contentsOfDirectory(
          at: directory,
          includingPropertiesForKeys: [.isRegularFileKey],
          options: []
        )
      } catch {
        return .failed(.ioFailure)
      }

      var readableVaultIds = Set<String>()
      var artifactVaultIds = Set<String>()
      for url in urls {
        switch Self.classifyOwnedArtifact(name: url.lastPathComponent) {
        case .unrelated:
          continue
        case .malformed:
          return .failed(.invalidVaultId)
        case .stage(let vaultId):
          do {
            guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
              return .failed(.invalidEnvelope)
            }
            // Stages may be incomplete by design; their name alone binds them
            // to this vault for preservation during key-only cleanup.
            artifactVaultIds.insert(vaultId)
          } catch {
            return .failed(.ioFailure)
          }
        case .final(let vaultId):
          do {
            guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
              return .failed(.invalidEnvelope)
            }
            let envelope = try Data(contentsOf: url, options: .mappedIfSafe)
            guard envelope.count == Self.envelopeLength,
              Self.matchesVaultId(envelope: envelope, expectedVaultId: vaultId)
            else {
              return .failed(.invalidEnvelope)
            }
            artifactVaultIds.insert(vaultId)
            readableVaultIds.insert(vaultId)
          } catch {
            return .failed(.ioFailure)
          }
        }
      }
      return .listed(
        IOSVaultEnvelopeInventoryReport(
          readableVaultIds: readableVaultIds,
          artifactVaultIds: artifactVaultIds
        )
      )
    }
  }

  /// Removes one encrypted record; admission and ordering policy belongs to the coordinator.
  func delete(vaultId: String) -> IOSVaultEnvelopeDeletion {
    withLock {
      guard let finalURL = resolve(vaultId: vaultId),
        let stageURL = resolveStage(vaultId: vaultId)
      else {
        return .failed(.invalidVaultId)
      }
      let finalExists = fileManager.fileExists(atPath: finalURL.path)
      let stageExists = fileManager.fileExists(atPath: stageURL.path)
      guard finalExists || stageExists else {
        return .missing
      }
      do {
        if finalExists {
          try fileManager.removeItem(at: finalURL)
        }
        if stageExists {
          try fileManager.removeItem(at: stageURL)
        }
        guard !fileManager.fileExists(atPath: finalURL.path),
          !fileManager.fileExists(atPath: stageURL.path)
        else {
          return .failed(.ioFailure)
        }
        return .deleted
      } catch {
        return .failed(.ioFailure)
      }
    }
  }

  private func resolve(vaultId: String) -> URL? {
    guard Self.isValidVaultId(vaultId) else {
      return nil
    }
    return directory.appendingPathComponent("\(vaultId)\(Self.fileSuffix)", isDirectory: false)
  }

  private func resolveStage(vaultId: String) -> URL? {
    guard Self.isValidVaultId(vaultId) else {
      return nil
    }
    return directory.appendingPathComponent("\(vaultId)\(Self.stageSuffix)", isDirectory: false)
  }

  private func synchronizeAndClose(_ url: URL) throws {
    let handle = try FileHandle(forWritingTo: url)
    do {
      try handle.synchronize()
      try handle.close()
    } catch {
      try? handle.close()
      throw error
    }
  }

  private func withLock<T>(_ operation: () -> T) -> T {
    monitor.lock()
    defer { monitor.unlock() }
    return operation()
  }

  private static let envelopeLength = 124
  private static let fileSuffix = ".vault"
  private static let stageSuffix = ".vault.stage"

  private enum OwnedArtifact {
    case unrelated
    case malformed
    case final(String)
    case stage(String)
  }

  private static func classifyOwnedArtifact(name: String) -> OwnedArtifact {
    if name.hasSuffix(stageSuffix) {
      let vaultId = String(name.dropLast(stageSuffix.count))
      return isValidVaultId(vaultId) ? .stage(vaultId) : .malformed
    }
    if name.hasSuffix(fileSuffix) {
      let vaultId = String(name.dropLast(fileSuffix.count))
      return isValidVaultId(vaultId) ? .final(vaultId) : .malformed
    }
    // A vault-like extension with any other shape is conservatively treated
    // as malformed rather than ignored while deciding whether to delete keys.
    return name.contains(fileSuffix) ? .malformed : .unrelated
  }

  private static func isValidVaultId(_ value: String) -> Bool {
    value.utf8.count == 32 && value.utf8.allSatisfy { byte in
      (48...57).contains(byte) || (97...102).contains(byte)
    }
  }

  private static func matchesVaultId(envelope: Data, expectedVaultId: String) -> Bool {
    var aad = Data(count: 44)
    var ciphertext = Data(count: 64)
    var tag = Data(count: 16)
    let status = envelope.withUnsafeBytes { envelopeBytes in
      aad.withUnsafeMutableBytes { aadBytes in
        ciphertext.withUnsafeMutableBytes { ciphertextBytes in
          tag.withUnsafeMutableBytes { tagBytes in
            wren_vault_parse_envelope(
              envelopeBytes.baseAddress?.assumingMemoryBound(to: UInt8.self),
              envelopeBytes.count,
              aadBytes.baseAddress?.assumingMemoryBound(to: UInt8.self),
              aadBytes.count,
              ciphertextBytes.baseAddress?.assumingMemoryBound(to: UInt8.self),
              ciphertextBytes.count,
              tagBytes.baseAddress?.assumingMemoryBound(to: UInt8.self),
              tagBytes.count
            )
          }
        }
      }
    }
    guard status == 0 else { return false }
    let embeddedVaultId = aad.subdata(in: 12..<28).map { String(format: "%02x", $0) }.joined()
    return embeddedVaultId == expectedVaultId
  }
}
