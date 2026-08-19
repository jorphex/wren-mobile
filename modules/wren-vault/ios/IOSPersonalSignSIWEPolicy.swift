import Foundation

struct IOSPersonalSignSIWE: Equatable {
  let scheme: String?
  let domain: String
  let address: String
  let statement: String?
  let uri: String
  let version: String
  let chainId: String
  let nonce: String
  let issuedAt: String
  let expirationTime: String?
  let notBefore: String?
  let requestId: String?
  let resources: [String]
}

struct IOSPersonalSignSIWEReview: Equatable {
  let messageLooksLikeSIWE: Bool
  let siwe: IOSPersonalSignSIWE?
  let risks: [IOSPersonalSignRisk]
}

/// Parses only the exact native-decoded message. JavaScript supplies neither
/// SIWE fields nor risk verdicts. Unsupported or malformed SIWE-looking text
/// remains reviewable only with an explicit native malformed warning.
enum IOSPersonalSignSIWEPolicy {
  static func review(
    message: String,
    selectedAddress: String,
    selectedChainId: String,
    requesterURL: String?,
    nowSeconds: Int64
  ) -> IOSPersonalSignSIWEReview {
    review(
      message: message,
      selectedAddress: selectedAddress,
      selectedChainId: selectedChainId,
      requesterURL: requesterURL,
      now: Date(timeIntervalSince1970: TimeInterval(nowSeconds))
    )
  }

  static func review(
    message: String,
    selectedAddress: String,
    selectedChainId: String,
    requesterURL: String?,
    now: Date
  ) -> IOSPersonalSignSIWEReview {
    guard message.contains(marker) else {
      return IOSPersonalSignSIWEReview(messageLooksLikeSIWE: false, siwe: nil, risks: [])
    }
    guard let siwe = parse(message) else {
      return IOSPersonalSignSIWEReview(
        messageLooksLikeSIWE: true,
        siwe: nil,
        risks: [.siweMalformed]
      )
    }

    var risks: [IOSPersonalSignRisk] = [.siweOriginUnverified]
    if let requesterURL,
      !originMatches(requesterURL: requesterURL, scheme: siwe.scheme, domain: siwe.domain)
    {
      risks.append(.siweOriginMismatch)
    }
    if siwe.address.lowercased() != selectedAddress {
      risks.append(.siweAddressMismatch)
    }
    if siwe.chainId != String(selectedChainId.dropFirst("eip155:".count)) {
      risks.append(.siweChainMismatch)
    }
    if let expirationTime = siwe.expirationTime,
      let expiration = parseDate(expirationTime),
      expiration <= now
    {
      risks.append(.siweExpired)
    }
    if let notBefore = siwe.notBefore,
      let validFrom = parseDate(notBefore),
      validFrom > now
    {
      risks.append(.siweNotYetValid)
    }
    if let issuedAt = parseDate(siwe.issuedAt), issuedAt > now {
      risks.append(.siweIssuedInFuture)
    }
    return IOSPersonalSignSIWEReview(messageLooksLikeSIWE: true, siwe: siwe, risks: risks)
  }

  static func nextTimeRiskTransition(
    siwe: IOSPersonalSignSIWE?,
    after now: Date
  ) -> Date? {
    guard let siwe else { return nil }
    return [siwe.expirationTime, siwe.notBefore, siwe.issuedAt]
      .compactMap { $0.flatMap(parseDate) }
      .filter { $0 > now }
      .min()
  }

  private static func parse(_ message: String) -> IOSPersonalSignSIWE? {
    guard message.utf8.count <= maxMessageBytes,
      message.utf8.allSatisfy({ $0 < 0x80 }),
      !message.contains("\r")
    else { return nil }
    let lines = message.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    guard lines.count >= 9,
      let header = parseHeader(lines[0]),
      isChecksummedAddress(lines[1]),
      lines[2].isEmpty
    else { return nil }

    let statement: String?
    let uriIndex: Int
    if lines.count > 4, lines[3].isEmpty, lines[4].hasPrefix("URI: ") {
      statement = nil
      uriIndex = 4
    } else if lines.count > 5, lines[4].isEmpty, lines[5].hasPrefix("URI: ") {
      guard lines[3].utf8.allSatisfy(isStatementByte) else { return nil }
      statement = lines[3]
      uriIndex = 5
    } else {
      return nil
    }

    guard uriIndex + 4 < lines.count,
      let uri = exactField("URI: ", line: lines[uriIndex]),
      isValidURI(uri),
      lines[uriIndex + 1] == "Version: 1",
      let chainId = exactField("Chain ID: ", line: lines[uriIndex + 2]),
      !chainId.isEmpty,
      chainId.utf8.allSatisfy({ (48...57).contains($0) }),
      Double(chainId)?.isFinite == true,
      let nonce = exactField("Nonce: ", line: lines[uriIndex + 3]),
      nonce.utf8.count >= 8,
      nonce.utf8.allSatisfy(isASCIIAlphanumeric),
      let issuedAt = exactField("Issued At: ", line: lines[uriIndex + 4]),
      parseDate(issuedAt) != nil
    else { return nil }

    var expirationTime: String?
    var notBefore: String?
    var requestId: String?
    var resources = [String]()
    var index = uriIndex + 5
    if index < lines.count, let value = exactField("Expiration Time: ", line: lines[index]) {
      guard parseDate(value) != nil else { return nil }
      expirationTime = value
      index += 1
    }
    if index < lines.count, let value = exactField("Not Before: ", line: lines[index]) {
      guard parseDate(value) != nil else { return nil }
      notBefore = value
      index += 1
    }
    if index < lines.count, let value = exactField("Request ID: ", line: lines[index]) {
      guard value.utf8.allSatisfy(isPCharByte), hasValidPercentEncoding(value) else { return nil }
      requestId = value
      index += 1
    }
    if index < lines.count, lines[index] == "Resources:" {
      index += 1
      while index < lines.count {
        guard let resource = exactField("- ", line: lines[index]), isValidURI(resource) else {
          return nil
        }
        resources.append(resource)
        index += 1
      }
    }
    guard index == lines.count else { return nil }

    return IOSPersonalSignSIWE(
      scheme: header.scheme,
      domain: header.domain,
      address: lines[1],
      statement: statement,
      uri: uri,
      version: "1",
      chainId: chainId,
      nonce: nonce,
      issuedAt: issuedAt,
      expirationTime: expirationTime,
      notBefore: notBefore,
      requestId: requestId,
      resources: resources
    )
  }

  private static func parseHeader(_ line: String) -> (scheme: String?, domain: String)? {
    guard line.hasSuffix(markerWithColon) else { return nil }
    let prefix = String(line.dropLast(markerWithColon.count))
    let scheme: String?
    let domain: String
    if let separator = prefix.range(of: "://") {
      let candidate = String(prefix[..<separator.lowerBound])
      guard isValidScheme(candidate) else { return nil }
      scheme = candidate
      domain = String(prefix[separator.upperBound...])
    } else {
      scheme = nil
      domain = prefix
    }
    guard isValidAuthority(domain, scheme: scheme ?? "https") else { return nil }
    return (scheme, domain)
  }

  private static func originMatches(
    requesterURL: String,
    scheme: String?,
    domain: String
  ) -> Bool {
    guard let requester = URLComponents(string: requesterURL),
      let claimed = URLComponents(string: "\(scheme ?? "https")://\(domain)"),
      let requesterHost = requester.host?.lowercased(),
      let claimedHost = claimed.host?.lowercased()
    else { return false }
    return requesterHost == claimedHost &&
      normalizedPort(requester.port, scheme: requester.scheme) ==
        normalizedPort(claimed.port, scheme: claimed.scheme)
  }

  private static func normalizedPort(_ port: Int?, scheme: String?) -> Int? {
    if scheme?.lowercased() == "https", port == 443 { return nil }
    if scheme?.lowercased() == "http", port == 80 { return nil }
    return port
  }

  private static func isValidAuthority(_ authority: String, scheme: String) -> Bool {
    guard !authority.isEmpty,
      authority.utf8.allSatisfy({ $0 > 0x20 && $0 < 0x7f }),
      authority.utf8.allSatisfy(isAuthorityByte),
      !authority.contains("/"),
      !authority.contains("?"),
      !authority.contains("#"),
      hasValidPercentEncoding(authority),
      let components = URLComponents(string: "\(scheme)://\(authority)"),
      components.host?.isEmpty == false,
      components.percentEncodedPath.isEmpty,
      components.query == nil,
      components.fragment == nil
    else { return false }
    return true
  }

  private static func isValidURI(_ value: String) -> Bool {
    guard !value.isEmpty,
      value.utf8.allSatisfy({ $0 > 0x20 && $0 < 0x7f }),
      value.utf8.allSatisfy(isURIByte),
      hasValidPercentEncoding(value),
      let components = URLComponents(string: value),
      let scheme = components.scheme,
      isValidScheme(scheme),
      components.url != nil
    else { return false }
    return true
  }

  private static func isValidScheme(_ value: String) -> Bool {
    guard let first = value.utf8.first, isASCIIAlpha(first) else { return false }
    return value.utf8.dropFirst().allSatisfy { byte in
      isASCIIAlphanumeric(byte) || byte == 43 || byte == 45 || byte == 46
    }
  }

  private static func exactField(_ prefix: String, line: String) -> String? {
    line.hasPrefix(prefix) ? String(line.dropFirst(prefix.count)) : nil
  }

  private static func parseDate(_ value: String) -> Date? {
    guard let parts = parseDateTimeParts(value), parts.second != 60 else { return nil }
    let days = daysFromCivil(year: parts.year, month: parts.month, day: parts.day)
    let seconds = days * 86_400 + Int64(parts.hour * 3_600 + parts.minute * 60 + parts.second) -
      parts.offsetSeconds
    return Date(
      timeIntervalSince1970: TimeInterval(seconds) + TimeInterval(parts.fractionMillis) / 1_000
    )
  }

  private static func parseDateTimeParts(_ value: String) -> DateTimeParts? {
    let range = NSRange(value.startIndex..<value.endIndex, in: value)
    guard let match = dateExpression.firstMatch(in: value, range: range), match.range == range,
      let year = captureInt(match, 1, in: value),
      let month = captureInt(match, 2, in: value),
      let day = captureInt(match, 3, in: value),
      let hour = captureInt(match, 4, in: value),
      let minute = captureInt(match, 5, in: value),
      let second = captureInt(match, 6, in: value),
      day <= daysInMonth(year: year, month: month),
      let zone = capture(match, 8, in: value)
    else { return nil }

    let fraction = capture(match, 7, in: value)?.dropFirst() ?? ""
    let fractionMillis = Int(String(fraction.prefix(3)).padding(toLength: 3, withPad: "0", startingAt: 0)) ?? 0
    let offsetSeconds: Int64
    if zone.lowercased() == "z" {
      offsetSeconds = 0
    } else {
      guard let sign = zone.first,
        let offsetHour = Int(zone.dropFirst().prefix(2)),
        let offsetMinute = Int(zone.suffix(2))
      else { return nil }
      let magnitude = Int64(offsetHour * 3_600 + offsetMinute * 60)
      offsetSeconds = sign == "-" ? -magnitude : magnitude
    }
    return DateTimeParts(
      year: year,
      month: month,
      day: day,
      hour: hour,
      minute: minute,
      second: second,
      fractionMillis: fractionMillis,
      offsetSeconds: offsetSeconds
    )
  }

  private static func capture(
    _ match: NSTextCheckingResult,
    _ index: Int,
    in value: String
  ) -> String? {
    let range = match.range(at: index)
    guard range.location != NSNotFound, let swiftRange = Range(range, in: value) else { return nil }
    return String(value[swiftRange])
  }

  private static func captureInt(
    _ match: NSTextCheckingResult,
    _ index: Int,
    in value: String
  ) -> Int? {
    capture(match, index, in: value).flatMap(Int.init)
  }

  private static func daysFromCivil(year: Int, month: Int, day: Int) -> Int64 {
    let adjustedYear = year - (month <= 2 ? 1 : 0)
    let era = Int(floor(Double(adjustedYear) / 400))
    let yearOfEra = adjustedYear - era * 400
    let shiftedMonth = month + (month > 2 ? -3 : 9)
    let dayOfYear = (153 * shiftedMonth + 2) / 5 + day - 1
    let dayOfEra = yearOfEra * 365 + yearOfEra / 4 - yearOfEra / 100 + dayOfYear
    return Int64(era * 146_097 + dayOfEra - 719_468)
  }

  private static func daysInMonth(year: Int, month: Int) -> Int {
    switch month {
    case 1, 3, 5, 7, 8, 10, 12: return 31
    case 4, 6, 9, 11: return 30
    case 2: return year.isMultiple(of: 4) && (!year.isMultiple(of: 100) || year.isMultiple(of: 400)) ? 29 : 28
    default: return 0
    }
  }

  private static func isChecksummedAddress(_ value: String) -> Bool {
    guard value.utf8.count == 42, value.hasPrefix("0x") else { return false }
    let digits = Array(value.dropFirst(2).utf8)
    guard digits.allSatisfy(isHexDigit) else { return false }
    let lowercase = digits.map { byte in (65...70).contains(byte) ? byte + 32 : byte }
    let hash = IOSKeccak256.hash(lowercase)
    for index in lowercase.indices where (97...102).contains(lowercase[index]) {
      let nibble = index.isMultiple(of: 2) ? hash[index / 2] >> 4 : hash[index / 2] & 0x0f
      let expected = nibble >= 8 ? lowercase[index] - 32 : lowercase[index]
      if digits[index] != expected { return false }
    }
    return true
  }

  private static func hasValidPercentEncoding(_ value: String) -> Bool {
    let bytes = Array(value.utf8)
    var index = 0
    while index < bytes.count {
      if bytes[index] == 37 {
        guard index + 2 < bytes.count,
          isHexDigit(bytes[index + 1]),
          isHexDigit(bytes[index + 2])
        else { return false }
        index += 3
      } else {
        index += 1
      }
    }
    return true
  }

  private static func isStatementByte(_ byte: UInt8) -> Bool {
    (97...122).contains(byte) || (65...90).contains(byte) || (48...57).contains(byte) ||
      (32...33).contains(byte) || (35...36).contains(byte) || (38...59).contains(byte) ||
      byte == 61 || (63...64).contains(byte) || byte == 91 || byte == 93 ||
      byte == 95 || byte == 126
  }

  private static func isPCharByte(_ byte: UInt8) -> Bool {
    isASCIIAlphanumeric(byte) || byte == 37 || byte == 33 || byte == 36 ||
      (38...46).contains(byte) || (58...59).contains(byte) || byte == 61 ||
      byte == 64 || byte == 95 || byte == 126
  }

  private static func isAuthorityByte(_ byte: UInt8) -> Bool {
    isPCharByte(byte) || byte == 91 || byte == 93
  }

  private static func isURIByte(_ byte: UInt8) -> Bool {
    isPCharByte(byte) || byte == 47 || byte == 63 || byte == 35 ||
      byte == 91 || byte == 93
  }

  private static func isASCIIAlphanumeric(_ byte: UInt8) -> Bool {
    isASCIIAlpha(byte) || (48...57).contains(byte)
  }

  private static func isASCIIAlpha(_ byte: UInt8) -> Bool {
    (65...90).contains(byte) || (97...122).contains(byte)
  }

  private static func isHexDigit(_ byte: UInt8) -> Bool {
    (48...57).contains(byte) || (65...70).contains(byte) || (97...102).contains(byte)
  }

  private static let marker = "wants you to sign in with your Ethereum account"
  private static let markerWithColon = " wants you to sign in with your Ethereum account:"
  private static let maxMessageBytes = 8_192
  private static let dateExpression = try! NSRegularExpression(
    pattern: #"^([0-9]{4})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])[Tt]"# +
      #"([01][0-9]|2[0-3]):([0-5][0-9]):([0-5][0-9]|60)(\.[0-9]+)?"# +
      #"([Zz]|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$"#
  )

  private struct DateTimeParts {
    let year: Int
    let month: Int
    let day: Int
    let hour: Int
    let minute: Int
    let second: Int
    let fractionMillis: Int
    let offsetSeconds: Int64
  }
}

private enum IOSKeccak256 {
  static func hash(_ bytes: [UInt8]) -> [UInt8] {
    var state = [UInt64](repeating: 0, count: 25)
    var offset = 0
    while bytes.count - offset >= rate {
      absorb(Array(bytes[offset..<(offset + rate)]), into: &state)
      permute(&state)
      offset += rate
    }
    let remaining = Array(bytes[offset...])
    absorb(remaining, into: &state)
    state[remaining.count / 8] ^= UInt64(0x01) << UInt64((remaining.count % 8) * 8)
    state[(rate - 1) / 8] ^= UInt64(0x80) << 56
    permute(&state)
    var output = [UInt8]()
    output.reserveCapacity(32)
    for index in 0..<4 {
      let lane = state[index]
      for shift in 0..<8 { output.append(UInt8(truncatingIfNeeded: lane >> UInt64(shift * 8))) }
    }
    return output
  }

  private static func absorb(_ bytes: [UInt8], into state: inout [UInt64]) {
    for (index, byte) in bytes.enumerated() {
      state[index / 8] ^= UInt64(byte) << UInt64((index % 8) * 8)
    }
  }

  private static func permute(_ state: inout [UInt64]) {
    for round in 0..<24 {
      var columns = [UInt64](repeating: 0, count: 5)
      for x in 0..<5 {
        columns[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20]
      }
      for x in 0..<5 {
        let delta = columns[(x + 4) % 5] ^ rotateLeft(columns[(x + 1) % 5], by: 1)
        for y in 0..<5 { state[x + 5 * y] ^= delta }
      }

      var current = state[1]
      for index in 0..<24 {
        let destination = piLane[index]
        let saved = state[destination]
        state[destination] = rotateLeft(current, by: rotation[index])
        current = saved
      }

      for y in 0..<5 {
        let start = y * 5
        let row = Array(state[start..<(start + 5)])
        for x in 0..<5 {
          state[start + x] = row[x] ^ ((~row[(x + 1) % 5]) & row[(x + 2) % 5])
        }
      }
      state[0] ^= roundConstants[round]
    }
  }

  private static func rotateLeft(_ value: UInt64, by shift: Int) -> UInt64 {
    (value << UInt64(shift)) | (value >> UInt64(64 - shift))
  }

  private static let rate = 136
  private static let rotation = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44]
  private static let piLane = [10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1]
  private static let roundConstants: [UInt64] = [
    0x0000000000000001, 0x0000000000008082, 0x800000000000808a,
    0x8000000080008000, 0x000000000000808b, 0x0000000080000001,
    0x8000000080008081, 0x8000000000008009, 0x000000000000008a,
    0x0000000000000088, 0x0000000080008009, 0x000000008000000a,
    0x000000008000808b, 0x800000000000008b, 0x8000000000008089,
    0x8000000000008003, 0x8000000000008002, 0x8000000000000080,
    0x000000000000800a, 0x800000008000000a, 0x8000000080008081,
    0x8000000000008080, 0x0000000080000001, 0x8000000080008008,
  ]
}
