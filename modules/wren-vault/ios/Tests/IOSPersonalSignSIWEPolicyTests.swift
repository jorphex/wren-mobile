import Foundation
import XCTest

@testable import WrenVault

final class IOSPersonalSignSIWEPolicyTests: XCTestCase {
  private let selectedAddress = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2"
  private let checksummedAddress = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
  private let otherAddress = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
  private let now: Int64 = 1_800_000_000

  func testParsesNativeBytesIntoBoundedSIWEClaims() throws {
    let review = IOSPersonalSignSIWEPolicy.review(
      message: message(),
      selectedAddress: selectedAddress,
      selectedChainId: "eip155:1",
      requesterURL: "https://example.com/",
      nowSeconds: now
    )

    XCTAssertTrue(review.messageLooksLikeSIWE)
    XCTAssertEqual(review.risks, [.siweOriginUnverified])
    let siwe = try XCTUnwrap(review.siwe)
    XCTAssertEqual(siwe.domain, "example.com")
    XCTAssertEqual(siwe.address, checksummedAddress)
    XCTAssertEqual(siwe.statement, "I accept the Example Terms.")
    XCTAssertEqual(siwe.uri, "https://example.com/login")
    XCTAssertEqual(siwe.chainId, "1")
    XCTAssertEqual(siwe.nonce, "32891756")
  }

  func testReportsOriginAccountChainAndDistinctSIWETimeRisks() {
    let review = IOSPersonalSignSIWEPolicy.review(
      message: message(
        domain: "evil.example",
        address: otherAddress,
        chainId: "5",
        issuedAt: "2030-01-01T00:00:00Z",
        optionalFields: "\nExpiration Time: 2020-01-01T00:00:00Z\nNot Before: 2030-01-01T00:00:00Z"
      ),
      selectedAddress: selectedAddress,
      selectedChainId: "eip155:1",
      requesterURL: "https://example.com/",
      nowSeconds: now
    )

    XCTAssertEqual(review.risks, [
      .siweOriginUnverified,
      .siweOriginMismatch,
      .siweAddressMismatch,
      .siweChainMismatch,
      .siweExpired,
      .siweNotYetValid,
      .siweIssuedInFuture,
    ])
  }

  func testFractionalAndLowercaseRFC3339TimesMatchMillisecondRiskSemantics() throws {
    let expiration = "2027-01-15t08:00:00.123456789z"
    let text = message(optionalFields: "\nExpiration Time: \(expiration)")
    let justBefore = Date(timeIntervalSince1970: 1_800_000_000.122)
    let atTruncatedMillisecond = Date(timeIntervalSince1970: 1_800_000_000.123)

    let before = IOSPersonalSignSIWEPolicy.review(
      message: text,
      selectedAddress: selectedAddress,
      selectedChainId: "eip155:1",
      requesterURL: "https://example.com/",
      now: justBefore
    )
    XCTAssertNotNil(before.siwe)
    XCTAssertFalse(before.risks.contains(.siweExpired))

    let expired = IOSPersonalSignSIWEPolicy.review(
      message: text,
      selectedAddress: selectedAddress,
      selectedChainId: "eip155:1",
      requesterURL: "https://example.com/",
      now: atTruncatedMillisecond
    )
    XCTAssertTrue(expired.risks.contains(.siweExpired))
    XCTAssertEqual(
      IOSPersonalSignSIWEPolicy.nextTimeRiskTransition(siwe: before.siwe, after: justBefore),
      atTruncatedMillisecond
    )

    let offset = IOSPersonalSignSIWEPolicy.review(
      message: message(optionalFields: "\nExpiration Time: 2027-01-15T13:30:00.123456+05:30"),
      selectedAddress: selectedAddress,
      selectedChainId: "eip155:1",
      requesterURL: nil,
      now: atTruncatedMillisecond
    )
    XCTAssertTrue(offset.risks.contains(.siweExpired))
  }

  func testTimeSyntaxValidatesCalendarDatesAndAcceptsSharedLeapSecondSyntax() {
    let invalidDate = IOSPersonalSignSIWEPolicy.review(
      message: message(issuedAt: "2025-02-29T00:00:00Z"),
      selectedAddress: selectedAddress,
      selectedChainId: "eip155:1",
      requesterURL: nil,
      nowSeconds: now
    )
    XCTAssertNil(invalidDate.siwe)
    XCTAssertEqual(invalidDate.risks, [.siweMalformed])

    let leapSecond = IOSPersonalSignSIWEPolicy.review(
      message: message(issuedAt: "2025-01-01T00:00:60Z"),
      selectedAddress: selectedAddress,
      selectedChainId: "eip155:1",
      requesterURL: nil,
      nowSeconds: now
    )
    XCTAssertNil(leapSecond.siwe)
    XCTAssertEqual(leapSecond.risks, [.siweMalformed])
  }

  func testNextTransitionIncludesRiskRemovalBoundaries() throws {
    let review = IOSPersonalSignSIWEPolicy.review(
      message: message(
        issuedAt: "2027-01-15T08:00:02Z",
        optionalFields: "\nExpiration Time: 2027-01-15T08:00:03Z\nNot Before: 2027-01-15T08:00:01Z"
      ),
      selectedAddress: selectedAddress,
      selectedChainId: "eip155:1",
      requesterURL: nil,
      now: Date(timeIntervalSince1970: 1_800_000_000)
    )
    let siwe = try XCTUnwrap(review.siwe)

    XCTAssertEqual(
      IOSPersonalSignSIWEPolicy.nextTimeRiskTransition(
        siwe: siwe,
        after: Date(timeIntervalSince1970: 1_800_000_000)
      ),
      Date(timeIntervalSince1970: 1_800_000_001)
    )
  }

  func testMalformedOrNonchecksummedSIWELookingTextFailsToWarning() {
    let malformed = IOSPersonalSignSIWEPolicy.review(
      message: "example.com wants you to sign in with your Ethereum account: malformed",
      selectedAddress: selectedAddress,
      selectedChainId: "eip155:1",
      requesterURL: nil,
      nowSeconds: now
    )
    XCTAssertTrue(malformed.messageLooksLikeSIWE)
    XCTAssertNil(malformed.siwe)
    XCTAssertEqual(malformed.risks, [.siweMalformed])

    let badChecksum = IOSPersonalSignSIWEPolicy.review(
      message: message(address: selectedAddress),
      selectedAddress: selectedAddress,
      selectedChainId: "eip155:1",
      requesterURL: "https://example.com/",
      nowSeconds: now
    )
    XCTAssertNil(badChecksum.siwe)
    XCTAssertEqual(badChecksum.risks, [.siweMalformed])

    let nonfiniteChain = IOSPersonalSignSIWEPolicy.review(
      message: message(chainId: String(repeating: "9", count: 400)),
      selectedAddress: selectedAddress,
      selectedChainId: "eip155:1",
      requesterURL: nil,
      nowSeconds: now
    )
    XCTAssertNil(nonfiniteChain.siwe)
    XCTAssertEqual(nonfiniteChain.risks, [.siweMalformed])
  }

  func testRequestParserDerivesSIWEFromExactMessageHex() throws {
    let exactMessage = message()
    var record = validPersonalSignRecord(message: exactMessage)
    var request = try IOSPersonalSignRequest(record: record, nowSeconds: now)
    defer { request.clearBuffers() }

    XCTAssertTrue(request.messageLooksLikeSIWE)
    XCTAssertEqual(request.siwe?.domain, "example.com")
    XCTAssertEqual(request.risks, [.unverifiedRequester, .siweOriginUnverified])

    record["messageHex"] = hex(
      "example.com wants you to sign in with your Ethereum account: malformed"
    )
    var malformed = try IOSPersonalSignRequest(record: record, nowSeconds: now)
    defer { malformed.clearBuffers() }
    XCTAssertNil(malformed.siwe)
    XCTAssertEqual(malformed.risks, [.unverifiedRequester, .siweMalformed])
  }

  func testSIWEApprovalRequiresInspectionAndBothFreshAcknowledgements() {
    let incomplete = IOSPersonalSignApprovalRequirements(
      messageExpanded: true,
      needsHexInspection: false,
      hasViewedHex: false,
      requiresSIWEAcknowledgements: true,
      understandsUnverifiedRequester: true,
      reviewedSIWEClaims: false
    )
    XCTAssertFalse(incomplete.satisfied)

    let complete = IOSPersonalSignApprovalRequirements(
      messageExpanded: true,
      needsHexInspection: true,
      hasViewedHex: true,
      requiresSIWEAcknowledgements: true,
      understandsUnverifiedRequester: true,
      reviewedSIWEClaims: true
    )
    XCTAssertTrue(complete.satisfied)
  }

  private func message(
    domain: String = "example.com",
    address: String? = nil,
    chainId: String = "1",
    issuedAt: String = "2025-01-01T00:00:00Z",
    optionalFields: String = ""
  ) -> String {
    """
    \(domain) wants you to sign in with your Ethereum account:
    \(address ?? checksummedAddress)

    I accept the Example Terms.

    URI: https://\(domain)/login
    Version: 1
    Chain ID: \(chainId)
    Nonce: 32891756
    Issued At: \(issuedAt)\(optionalFields)
    """
  }

  private func validPersonalSignRecord(message: String) -> [String: Any] {
    [
      "kind": "personalSign",
      "identity": "topic:99",
      "vaultId": "55555555555555555555555555555555",
      "accountType": "seed",
      "address": selectedAddress,
      "derivationPath": "m/44'/60'/0'/0/7",
      "chainId": "eip155:1",
      "expiresAt": NSNumber(value: now + 60),
      "requesterLabel": "Example",
      "requesterUrl": "https://example.com/",
      "messageHex": hex(message),
    ]
  }

  private func hex(_ value: String) -> String {
    "0x" + Data(value.utf8).map { String(format: "%02x", $0) }.joined()
  }
}
