import Foundation
import XCTest

/// This source is excluded from the production pod. Add it to an iOS XCTest
/// target that links the `WrenVault` pod and its generated Rust core library.
@testable import WrenVault

final class IOSVaultEnvelopeStoreTests: XCTestCase {
  private let fileManager = FileManager.default
  private let vaultId = "33333333333333333333333333333333"
  private var directory: URL!

  override func setUpWithError() throws {
    directory = fileManager.temporaryDirectory
      .appendingPathComponent("IOSVaultEnvelopeStoreTests-\(UUID().uuidString)", isDirectory: true)
    try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    defer { directory = nil }
    try? fileManager.removeItem(at: directory)
  }

  func testWriteMovesPreparedStageToFinal() throws {
    let store = try makeStore()

    XCTAssertStored(store.write(vaultId: vaultId, envelope: fixtureEnvelope))
    XCTAssertFalse(fileManager.fileExists(atPath: stageURL.path))
    XCTAssertEqual(try Data(contentsOf: finalURL), fixtureEnvelope)
    guard case .found(let stored) = store.read(vaultId: vaultId) else {
      return XCTFail("expected readable final envelope")
    }
    XCTAssertEqual(stored, fixtureEnvelope)
  }

  func testPreexistingFinalIsNotOverwritten() throws {
    let original = Data([0x01, 0x02, 0x03])
    try original.write(to: finalURL)

    XCTAssertExisting(store().write(vaultId: vaultId, envelope: fixtureEnvelope))
    XCTAssertEqual(try Data(contentsOf: finalURL), original)
  }

  func testPreexistingStageIsNotOverwritten() throws {
    let original = Data([0x04, 0x05])
    try original.write(to: stageURL)

    XCTAssertExisting(store().write(vaultId: vaultId, envelope: fixtureEnvelope))
    XCTAssertEqual(try Data(contentsOf: stageURL), original)
  }

  func testPartialStageIsAttributedButNotReadable() throws {
    try Data([0x06]).write(to: stageURL)

    guard case .listed(let inventory) = store().listVaultIds() else {
      return XCTFail("expected inventory")
    }
    XCTAssertEqual(inventory.artifactVaultIds, Set([vaultId]))
    XCTAssertTrue(inventory.readableVaultIds.isEmpty)
  }

  func testMalformedVaultLikeNameFailsInventory() throws {
    try Data([0x07]).write(to: directory.appendingPathComponent("bad.vault"))

    XCTAssertInventoryFailure(store().listVaultIds(), expected: .invalidVaultId)
  }

  func testMalformedFinalContentFailsInventory() throws {
    try Data([0x07]).write(to: finalURL)

    XCTAssertInventoryFailure(store().listVaultIds(), expected: .invalidEnvelope)
  }

  func testNonregularOwnedStageFailsInventory() throws {
    try fileManager.createDirectory(at: stageURL, withIntermediateDirectories: false)

    XCTAssertInventoryFailure(store().listVaultIds(), expected: .invalidEnvelope)
  }

  func testDeleteRemovesFinalAndStage() throws {
    try Data([0x08]).write(to: finalURL)
    try Data([0x09]).write(to: stageURL)

    XCTAssertDeleted(store().delete(vaultId: vaultId))
    XCTAssertFalse(fileManager.fileExists(atPath: finalURL.path))
    XCTAssertFalse(fileManager.fileExists(atPath: stageURL.path))
  }

  private func makeStore() throws -> IOSVaultEnvelopeStore {
    try IOSVaultEnvelopeStore(fileManager: fileManager, directory: directory)
  }

  private func store() -> IOSVaultEnvelopeStore {
    do {
      return try makeStore()
    } catch {
      XCTFail("failed to create temporary store: \(error)")
      fatalError("unreachable")
    }
  }

  private var finalURL: URL {
    directory.appendingPathComponent("\(vaultId).vault")
  }

  private var stageURL: URL {
    directory.appendingPathComponent("\(vaultId).vault.stage")
  }

  private var fixtureEnvelope: Data {
    Data(hexadecimal: """
      5752454e564c54000001010033333333333333333333333333333333
      44444444444444444444444400000040c55ce020e322f382b5a55a20
      22ddd7c11189f317caa6bd703b5e220a32c27b77f641b29bec2ada24
      c387aa94ee1234837cf9d1cb8deb9be856fa2e195d74432ddb04b2ba
      5cdd233700aec34628dd97c9
      """)!
  }

  private func XCTAssertStored(
    _ result: IOSVaultEnvelopeWrite,
    file: StaticString = #filePath,
    line: UInt = #line
  ) {
    guard case .stored = result else {
      return XCTFail("expected stored envelope", file: file, line: line)
    }
  }

  private func XCTAssertExisting(
    _ result: IOSVaultEnvelopeWrite,
    file: StaticString = #filePath,
    line: UInt = #line
  ) {
    guard case .failed(.existingEnvelope) = result else {
      return XCTFail("expected existing-envelope failure", file: file, line: line)
    }
  }

  private func XCTAssertDeleted(
    _ result: IOSVaultEnvelopeDeletion,
    file: StaticString = #filePath,
    line: UInt = #line
  ) {
    guard case .deleted = result else {
      return XCTFail("expected deleted envelope artifacts", file: file, line: line)
    }
  }

  private func XCTAssertInventoryFailure(
    _ result: IOSVaultEnvelopeInventory,
    expected: IOSVaultStorageFailure,
    file: StaticString = #filePath,
    line: UInt = #line
  ) {
    switch (result, expected) {
    case (.failed(.invalidVaultId), .invalidVaultId),
      (.failed(.invalidEnvelope), .invalidEnvelope):
      return
    default:
      XCTFail("expected matching inventory failure", file: file, line: line)
    }
  }
}

private extension Data {
  init?(hexadecimal value: String) {
    let digits = value.filter { !$0.isWhitespace }
    guard digits.count.isMultiple(of: 2) else { return nil }
    var bytes = Data()
    bytes.reserveCapacity(digits.count / 2)
    var index = digits.startIndex
    while index < digits.endIndex {
      let next = digits.index(index, offsetBy: 2)
      guard let byte = UInt8(digits[index..<next], radix: 16) else { return nil }
      bytes.append(byte)
      index = next
    }
    self = bytes
  }
}
