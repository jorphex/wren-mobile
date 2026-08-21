import Foundation
import XCTest

@testable import WrenVault

final class IOSWeb3KeystoreImportPolicyTests: XCTestCase {
  func testNativePickerAndSecretBuffersStayBoundedAndEphemeral() throws {
    let flow = try source("modules/wren-vault/ios/IOSSecretFlowController.swift")
    for fragment in [
      "UIDocumentPickerViewController(",
      "asCopy: false",
      "startAccessingSecurityScopedResource()",
      "stopAccessingSecurityScopedResource()",
      "InputStream(url: url)",
      "maxKeystoreFileBytes = 65_536",
      "maxKeystorePasswordBytes = 1_024",
      "IOSNativeSecret(capacity: password.count, length: password.count)",
      "Self.wipe($0)",
      "selectedKeystoreURL = nil",
      "V1 and scrypt keystores are not supported.",
    ] {
      XCTAssertTrue(flow.contains(fragment), "missing source boundary: \(fragment)")
    }
    XCTAssertFalse(flow.contains("copyToCacheDirectory"))
    XCTAssertFalse(flow.contains("getDocumentAsync"))
  }

  func testIndependentFalseGatePrecedesParsingAndBindsPublishedInventory() throws {
    let module = try source("modules/wren-vault/ios/WrenVaultModule.swift")
    let gate = try XCTUnwrap(
      module.range(of: "isKeystoreImport ? Self.web3KeystoreImportEnabled")?.lowerBound
    )
    let parser = try XCTUnwrap(
      module.range(of: "IOSSecretFlowRequest(record: request)", range: gate..<module.endIndex)?.lowerBound
    )
    XCTAssertLessThan(gate, parser)
    XCTAssertTrue(module.contains("private static let web3KeystoreImportEnabled = false"))
    XCTAssertTrue(module.contains("\"canImportKeystore\": false"))
    XCTAssertTrue(module.contains("latestSelectedChainAuthority != nil"))
    XCTAssertTrue(module.contains("latestOccupiedAddresses.contains(address)"))
  }

  func testCoreFailuresStayCoarseAndCommitRechecksAuthority() throws {
    let flow = try source("modules/wren-vault/ios/IOSSecretFlowController.swift")
    let operations = try source("modules/wren-vault/ios/IOSVaultSecretOperations.swift")
    let coordinator = try source("modules/wren-vault/ios/IOSVaultCoordinator.swift")
    for fragment in [
      "case .failed(.authenticationFailed)",
      "E_KEYSTORE_IMPORT_MALFORMED",
      "E_KEYSTORE_IMPORT_RESOURCE_LIMIT",
      "E_KEYSTORE_IMPORT_UNSUPPORTED",
      "keystoreAdmission(address)",
      "keystoreAdmission(address) == .available",
    ] {
      XCTAssertTrue(flow.contains(fragment), "missing flow policy: \(fragment)")
    }
    XCTAssertTrue(operations.contains("wren_vault_import_web3_keystore_v3("))
    XCTAssertTrue(operations.contains("let status = keystore.consume"))
    XCTAssertTrue(operations.contains("password.consume"))
    XCTAssertTrue(coordinator.contains("func createImportedKeystore("))
    XCTAssertTrue(coordinator.contains("finalValidation: finalValidation"))
  }

  private func source(_ relativePath: String) throws -> String {
    var current = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    while current.path != "/" {
      let candidate = current.appendingPathComponent(relativePath)
      if FileManager.default.fileExists(atPath: candidate.path) {
        return try String(contentsOf: candidate, encoding: .utf8)
      }
      current.deleteLastPathComponent()
    }
    throw NSError(
      domain: "IOSWeb3KeystoreImportPolicyTests",
      code: 1,
      userInfo: [NSLocalizedDescriptionKey: "repository source not found: \(relativePath)"]
    )
  }
}
