import Foundation
import XCTest

@testable import WrenVault

final class IOSSeedChildDerivationTests: XCTestCase {
  private let vaultId = "0123456789abcdef0123456789abcdef"

  func testPublicOnlyRequestMapsZeroBasedIndexesToCanonicalSeedPaths() throws {
    let first = try IOSSeedChildDerivationRequest(record: ["vaultId": vaultId, "index": 0])
    let last = try IOSSeedChildDerivationRequest(record: ["vaultId": vaultId, "index": 99])

    XCTAssertEqual(first.derivationPath, "m/44'/60'/0'/0/0")
    XCTAssertEqual(last.derivationPath, "m/44'/60'/0'/0/99")
    XCTAssertEqual(first.vaultId, vaultId)
    XCTAssertEqual(last.index, 99)
  }

  func testRequestRejectsBoundsKindsSecretsAndNonintegers() {
    for index: Any in [100, -1, 1.5, true, "1"] {
      XCTAssertThrowsError(
        try IOSSeedChildDerivationRequest(record: ["vaultId": vaultId, "index": index])
      )
    }
    XCTAssertThrowsError(try IOSSeedChildDerivationRequest(record: ["vaultId": vaultId]))
    XCTAssertThrowsError(try IOSSeedChildDerivationRequest(record: ["vaultId": vaultId, "index": 0, "path": "m/0'"]))
    XCTAssertThrowsError(try IOSSeedChildDerivationRequest(record: ["kind": "derive", "vaultId": vaultId, "index": 0]))
    XCTAssertThrowsError(try IOSSeedChildDerivationRequest(record: ["vaultId": vaultId.uppercased(), "index": 0]))
  }

  func testFormatsExactChecksummedPublicAddress() {
    let address = addressBytes("52908400098527886e0f7030069857d2e4169ee7")
    XCTAssertEqual(
      IOSSeedChildDerivationController.checksummedAddress(address),
      "0x52908400098527886E0F7030069857D2E4169EE7"
    )
    XCTAssertNil(IOSSeedChildDerivationController.checksummedAddress(Data(repeating: 0, count: 19)))
  }

  func testSourceKeepsDormantBoundaryPublicAndFailClosed() throws {
    let module = try source("WrenVaultModule.swift")
    let controller = try source("IOSSeedChildDerivationController.swift")
    let coordinator = try source("IOSVaultCoordinator.swift")

    XCTAssertTrue(module.contains("private static let secretFlowsEnabled = false"))
    XCTAssertTrue(module.contains("private static let seedAccountDerivationEnabled = false"))
    assertOrdered(module, [
      "AsyncFunction(\"deriveSeedAccountAsync\")",
      "guard Self.seedAccountDerivationEnabled",
      "IOSSeedChildDerivationRequest(record: request)",
      "seedChildDerivationAdmission(",
      "IOSSeedChildDerivationController(",
    ])
    XCTAssertTrue(module.contains("latestAdmittedVaultTypes[vaultId] == \"seed\""))
    XCTAssertTrue(module.contains("(48...57).contains(byte) || (97...102).contains(byte)"))
    XCTAssertTrue(module.contains("!latestDeletingVaultIds.contains(vaultId)"))
    XCTAssertTrue(module.contains("!latestAdmittedSigners.contains(where:"))
    XCTAssertTrue(module.contains("reconciliationEpoch.mayPublish(epoch: token.epoch)"))
    XCTAssertTrue(module.contains("seedChildDerivation?.interruptForSecurityFromModule()"))
    assertOrdered(module, [
      "AsyncFunction(\"deleteAuthorizedVaultAsync\")",
      "guard secretFlow == nil, signingFlow == nil, eip712SigningFlow == nil,",
      "seedChildDerivation == nil",
      "let authorizedVaultId = consumeDeleteAuthorization()",
    ])
    XCTAssertTrue(module.contains("\"outcome\": \"cancelled\""))
    XCTAssertTrue(module.contains("\"derivationPath\": derivationPath"))
    XCTAssertFalse(module.contains("seedAccountDerivationEnabled = true"))

    XCTAssertTrue(controller.contains(".deviceOwnerAuthentication"))
    XCTAssertTrue(controller.contains("context.invalidate()"))
    XCTAssertTrue(controller.contains("delivery.1?.invalidate()"))
    XCTAssertTrue(controller.contains("postAuthenticationValidation"))
    XCTAssertTrue(controller.contains("guard admissionIsCurrent(), !isTerminal"))
    XCTAssertTrue(controller.contains("path.resetBytes"))
    XCTAssertTrue(controller.contains("address.resetBytes"))
    XCTAssertFalse(controller.contains("mnemonic"))
    XCTAssertFalse(controller.contains("privateKey"))
    XCTAssertFalse(controller.contains("import UIKit"))

    assertOrdered(coordinator, [
      "func deriveSeedChildEvmAddress(",
      "preOpenValidation() ? nil : .unavailable",
      "postAuthenticationValidation()",
      "IOSVaultSecretOperations.deriveEvmAddress",
    ])
    XCTAssertTrue(coordinator.contains("discard: { result in"))
    XCTAssertTrue(coordinator.contains("authenticationContext: authenticationContext"))
  }

  private func source(_ name: String) throws -> String {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .appendingPathComponent(name)
    return try String(contentsOf: file, encoding: .utf8)
  }

  private func assertOrdered(
    _ source: String,
    _ needles: [String],
    file: StaticString = #filePath,
    line: UInt = #line
  ) {
    var location = source.startIndex
    for needle in needles {
      guard let range = source.range(of: needle, range: location..<source.endIndex) else {
        XCTFail("Missing ordered source fragment: \(needle)", file: file, line: line)
        return
      }
      location = range.upperBound
    }
  }

  private func addressBytes(_ hex: String) -> Data {
    var bytes = Data()
    var index = hex.startIndex
    while index < hex.endIndex {
      let next = hex.index(index, offsetBy: 2)
      bytes.append(UInt8(hex[index..<next], radix: 16)!)
      index = next
    }
    return bytes
  }
}
