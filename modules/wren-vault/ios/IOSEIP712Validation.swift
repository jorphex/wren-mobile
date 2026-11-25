import CoreFoundation
import Foundation

enum IOSEIP712Validation {
  static func decodeTypedData(_ value: String) -> Data? {
    guard value.hasPrefix("0x"), value.utf8.count >= 2,
      (value.utf8.count - 2).isMultiple(of: 2),
      (value.utf8.count - 2) / 2 <= 32_768
    else { return nil }
    let digits = value.dropFirst(2)
    guard digits.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
      return nil
    }
    var output = Data(capacity: digits.utf8.count / 2)
    var index = digits.startIndex
    while index < digits.endIndex {
      let next = digits.index(index, offsetBy: 2)
      guard let byte = UInt8(digits[index..<next], radix: 16) else { return nil }
      output.append(byte)
      index = next
    }
    // Rust separately parses it, but rejecting non-UTF-8 here prevents any
    // request from reaching UI/storage before it has a text byte contract.
    guard String(data: output, encoding: .utf8) != nil else {
      output.resetBytes(in: 0..<output.count)
      return nil
    }
    return output
  }

  static func matchesFields(
    _ candidate: Any?, _ expected: [(String, String)]
  ) -> Bool {
    guard let fields = candidate as? [Any], fields.count == expected.count else { return false }
    for (index, expectedField) in expected.enumerated() {
      guard let field = fields[index] as? [String: Any],
        Set(field.keys) == Set(["name", "type"]),
        field["name"] as? String == expectedField.0,
        field["type"] as? String == expectedField.1
      else { return false }
    }
    return true
  }

  static func exactBoolean(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber,
      CFGetTypeID(number) == CFBooleanGetTypeID()
    else { return nil }
    return number.boolValue
  }

  static func canonicalAddress(_ value: Any?) -> String? {
    guard let address = value as? String, address.utf8.count == 42,
      address.hasPrefix("0x"),
      address.dropFirst(2).utf8.allSatisfy({
        (48...57).contains($0) || (97...102).contains($0)
      })
    else { return nil }
    return address
  }

  static func compareDecimal(_ lhs: String, _ rhs: String) -> ComparisonResult {
    if lhs.count < rhs.count { return .orderedAscending }
    if lhs.count > rhs.count { return .orderedDescending }
    if lhs == rhs { return .orderedSame }
    return lhs.lexicographicallyPrecedes(rhs) ? .orderedAscending : .orderedDescending
  }

  static func validateTypes(_ types: [String: Any]) -> Bool {
    guard types.count <= 64 else { return false }
    for (name, candidate) in types {
      guard !name.isEmpty, name.utf8.count <= 64,
        let fields = candidate as? [Any], fields.count <= 64
      else { return false }
      var fieldNames = Set<String>()
      for field in fields {
        guard let object = field as? [String: Any], Set(object.keys) == ["name", "type"],
          let fieldName = object["name"] as? String, !fieldName.isEmpty,
          let fieldType = object["type"] as? String, !fieldType.isEmpty,
          fieldNames.insert(fieldName).inserted
        else { return false }
      }
    }
    return true
  }

  static func validateValue(_ value: Any, depth: Int = 0) -> Bool {
    guard depth <= 16 else { return false }
    if value is NSNull || value is String { return true }
    if let number = value as? NSNumber {
      return CFGetTypeID(number) == CFBooleanGetTypeID() || number.doubleValue.isFinite
    }
    if let array = value as? [Any] {
      return array.count <= 256 && array.allSatisfy { validateValue($0, depth: depth + 1) }
    }
    if let object = value as? [String: Any] {
      return object.count <= 64 && object.allSatisfy { !$0.key.isEmpty && validateValue($0.value, depth: depth + 1) }
    }
    return false
  }

  static func exactInteger(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
      number.doubleValue.isFinite, !CFNumberIsFloatType(number)
    else { return nil }
    let lexical = number.stringValue
    guard let integer = Int(lexical), String(integer) == lexical else { return nil }
    return integer
  }
}
