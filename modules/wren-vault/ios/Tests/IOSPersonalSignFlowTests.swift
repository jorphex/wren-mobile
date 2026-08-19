import Foundation
import XCTest

/// Wire into the same host XCTest target as IOSVaultEnvelopeStoreTests. These
/// parser/display tests do not require Keychain authentication or UIKit setup.
@testable import WrenVault

final class IOSPersonalSignFlowTests: XCTestCase {
  private let now: Int64 = 1_800_000_000

  func testParsesExactCanonicalRequestAndRecomputesText() throws {
    var request = try IOSPersonalSignRequest(record: validRecord(), nowSeconds: now)
    defer { request.clearBuffers() }

    XCTAssertEqual(request.safeMessageText, "hello")
    XCTAssertEqual(request.messageHex, "0x68656c6c6f")
    XCTAssertTrue(request.messageIsText)
    XCTAssertEqual(request.risks, [.unverifiedRequester])
  }

  func testRejectsExtraKeysUppercaseHexAndUnsafeExpiry() {
    var extra = validRecord()
    extra["display"] = "trusted"
    XCTAssertThrowsError(try IOSPersonalSignRequest(record: extra, nowSeconds: now))

    var uppercase = validRecord()
    uppercase["messageHex"] = "0xAB"
    XCTAssertThrowsError(try IOSPersonalSignRequest(record: uppercase, nowSeconds: now))

    var fractional = validRecord()
    fractional["expiresAt"] = NSNumber(value: Double(now) + 0.5)
    XCTAssertThrowsError(try IOSPersonalSignRequest(record: fractional, nowSeconds: now))
  }

  func testThirtyTwoBytesAreAlwaysOpaque() throws {
    var record = validRecord()
    record["messageHex"] = "0x" + String(repeating: "61", count: 32)
    var request = try IOSPersonalSignRequest(record: record, nowSeconds: now)
    defer { request.clearBuffers() }

    XCTAssertFalse(request.messageIsText)
    XCTAssertEqual(request.risks, [.unverifiedRequester, .opaqueMessage])
  }

  func testEscapesControlAndUnicodeFormatCharactersWithoutChangingBytes() throws {
    var record = validRecord()
    record["messageHex"] = "0x617070726f766500e2808e74686973"
    var request = try IOSPersonalSignRequest(record: record, nowSeconds: now)
    defer { request.clearBuffers() }

    XCTAssertEqual(request.safeMessageText, "approve\\u{0}\\u{200E}this")
    XCTAssertEqual(request.messageHex, record["messageHex"] as? String)
    XCTAssertEqual(request.risks, [.unverifiedRequester, .nonPrintingCharacters])
  }

  func testRejectsWrongAccountPathPairAndOversizedMessage() {
    var wrongPath = validRecord()
    wrongPath["derivationPath"] = NSNull()
    XCTAssertThrowsError(try IOSPersonalSignRequest(record: wrongPath, nowSeconds: now))

    var tooLarge = validRecord()
    tooLarge["messageHex"] = "0x" + String(repeating: "00", count: 8_193)
    XCTAssertThrowsError(try IOSPersonalSignRequest(record: tooLarge, nowSeconds: now))
  }

  func testAcceptsAndPreservesCanonicalNonzeroSeedPath() throws {
    var record = validRecord()
    record["derivationPath"] = "m/44'/60'/1'/0/7"
    var request = try IOSPersonalSignRequest(record: record, nowSeconds: now)
    defer { request.clearBuffers() }

    XCTAssertEqual(request.derivationPath, "m/44'/60'/1'/0/7")
  }

  func testAcceptsSafeIntegerPastExpiryForTerminalExpiredOutcome() throws {
    var record = validRecord()
    record["expiresAt"] = NSNumber(value: now - 1)
    var request = try IOSPersonalSignRequest(record: record, nowSeconds: now)
    defer { request.clearBuffers() }

    XCTAssertEqual(request.expiresAt, now - 1)
  }

  func testRejectsRequesterLabelControlAndFormatScalars() {
    for label in ["Example\u{0000}App", "Example\u{0085}App", "Example\u{200E}App"] {
      var record = validRecord()
      record["requesterLabel"] = label
      XCTAssertThrowsError(
        try IOSPersonalSignRequest(record: record, nowSeconds: now),
        "accepted unsafe requester label \(label.unicodeScalars.map(\.value))"
      )
    }
  }

  func testRejectsRequesterURLsThatJavaScriptWouldRewrite() {
    for url in [
      "https://example.com",
      "https://EXAMPLE.com/",
      "HTTPS://example.com/",
      "https://example.com:443/",
      "https://example.com/a/../b",
      "https://example.com/a b",
    ] {
      var record = validRecord()
      record["requesterUrl"] = url
      XCTAssertThrowsError(
        try IOSPersonalSignRequest(record: record, nowSeconds: now),
        "accepted noncanonical requester URL \(url)"
      )
    }
  }

  func testAcceptsConservativeCanonicalRequesterURL() throws {
    var record = validRecord()
    record["requesterUrl"] = "https://example.com:8443/a/%7e?q=x#y"
    var request = try IOSPersonalSignRequest(record: record, nowSeconds: now)
    defer { request.clearBuffers() }

    XCTAssertEqual(request.requesterURL, "https://example.com:8443/a/%7e?q=x#y")
  }

  private func validRecord() -> [String: Any] {
    [
      "kind": "personalSign",
      "identity": "topic:42",
      "vaultId": "33333333333333333333333333333333",
      "accountType": "seed",
      "address": "0x1111111111111111111111111111111111111111",
      "derivationPath": "m/44'/60'/0'/0/0",
      "chainId": "eip155:1",
      "expiresAt": NSNumber(value: now + 60),
      "requesterLabel": "Example",
      "requesterUrl": "https://example.com/",
      "messageHex": "0x68656c6c6f",
    ]
  }
}
