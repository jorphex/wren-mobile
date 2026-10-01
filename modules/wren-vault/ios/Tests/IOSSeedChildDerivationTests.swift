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
