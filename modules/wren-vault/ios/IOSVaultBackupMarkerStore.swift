import Foundation

/// A native-only seed-backup verification marker. The marker contains no
/// recovery material and is bound to exactly one canonical vault identifier.
final class IOSVaultBackupMarkerStore {
  private let fileManager: FileManager
  private let directory: URL
  private let monitor = NSLock()

  init(fileManager: FileManager = .default) throws {
    self.fileManager = fileManager
    let applicationSupport = try fileManager.url(
      for: .applicationSupportDirectory,
      in: .userDomainMask,
      appropriateFor: nil,
      create: true
    )
    directory = applicationSupport.appendingPathComponent("wren-vault-backup-markers", isDirectory: true)
    try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var protectedDirectory = directory
    try protectedDirectory.setResourceValues(values)
  }

  /// Missing, malformed, and unreadable records are all deliberately treated
  /// as unverified. No caller can write this marker through JavaScript.
  func isVerified(vaultId: String) -> Bool {
    withLock {
      guard let url = resolve(vaultId: vaultId),
        let expected = markerData(vaultId: vaultId),
        isValidMarker(at: url, expected: expected)
      else {
        return false
      }
      return true
    }
  }

  /// Commits one deterministic versioned marker with full file protection.
  /// Every fallible preparation targets a deterministic stage file; rename to
  /// the final name is the last fallible step. iOS does not offer a portable
  /// directory fsync here, so power-loss durability needs device qualification.
  func markVerified(vaultId: String) -> Bool {
    withLock {
      guard let finalURL = resolve(vaultId: vaultId),
        let stageURL = resolveStage(vaultId: vaultId),
        let data = markerData(vaultId: vaultId)
      else {
        return false
      }

      if isValidMarker(at: finalURL, expected: data) {
        return true
      }

      do {
        if fileManager.fileExists(atPath: stageURL.path) {
          try fileManager.removeItem(at: stageURL)
        }
        // Do not use Data.write(.atomic): its opaque auxiliary name cannot be
        // reconciled safely. A partial write is confined to our owned stage.
        try data.write(to: stageURL, options: [.completeFileProtection])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var protectedStageURL = stageURL
        try protectedStageURL.setResourceValues(values)
        try synchronizeAndClose(stageURL)

        if fileManager.fileExists(atPath: finalURL.path) {
          // Existing valid finals returned above. Only malformed/unprotected
          // finals may be replaced, and only after stage preparation succeeds.
          try fileManager.removeItem(at: finalURL)
        }
        try fileManager.moveItem(at: stageURL, to: finalURL)
        return true
      } catch {
        try? fileManager.removeItem(at: stageURL)
        return false
      }
    }
  }

  /// Marker state is non-authoritative. Once vault ciphertext/key deletion has
  /// completed, remove both owned marker artifacts best effort so a future ID
  /// cannot inherit stale backup status.
  func delete(vaultId: String) {
    withLock {
      guard let finalURL = resolve(vaultId: vaultId),
        let stageURL = resolveStage(vaultId: vaultId)
      else { return }
      try? fileManager.removeItem(at: finalURL)
      try? fileManager.removeItem(at: stageURL)
    }
  }

  private func isValidMarker(at url: URL, expected: Data) -> Bool {
    guard fileManager.fileExists(atPath: url.path),
      let values = try? url.resourceValues(
        forKeys: [.isRegularFileKey, .fileSizeKey, .isExcludedFromBackupKey]
      ),
      values.isRegularFile == true,
      values.fileSize == expected.count,
      values.isExcludedFromBackup == true,
      let data = try? Data(contentsOf: url, options: .mappedIfSafe),
      data == expected
    else {
      return false
    }
    return true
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

  private func resolve(vaultId: String) -> URL? {
    guard IOSVaultCryptography.isValidVaultId(vaultId) else { return nil }
    return directory.appendingPathComponent("\(vaultId).backup-v1", isDirectory: false)
  }

  private func resolveStage(vaultId: String) -> URL? {
    guard IOSVaultCryptography.isValidVaultId(vaultId) else { return nil }
    return directory.appendingPathComponent("\(vaultId).backup-v1.stage", isDirectory: false)
  }

  private func markerData(vaultId: String) -> Data? {
    guard IOSVaultCryptography.isValidVaultId(vaultId) else { return nil }
    return Data("wren-seed-backup-v1:\(vaultId)\n".utf8)
  }

  private func withLock<T>(_ operation: () -> T) -> T {
    monitor.lock()
    defer { monitor.unlock() }
    return operation()
  }
}
