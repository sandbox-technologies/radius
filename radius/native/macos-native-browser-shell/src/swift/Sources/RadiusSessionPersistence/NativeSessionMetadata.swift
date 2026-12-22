import Foundation
import ElectronBrowser

// Patch only assigned Radius metadata fields. Unknown values remain their
// original UTF-8 tokens: no Double conversion or Unicode-normalizing map of
// arbitrary JSON keys. Parsing and patching belong on the preparation worker.
struct NativeSessionMetadata {
  indirect enum Value: Sendable {
    case object(Range<Int>, [Member])
    case array(Range<Int>, [Value])
    case other(Range<Int>)
    var range: Range<Int> {
      switch self { case let .object(r, _), let .array(r, _), let .other(r): return r }
    }
  }
  struct Member: Sendable { let key: NativeBrowserSessionKey; let span: Range<Int>; let value: Value }
  struct Parser {
    let bytes: [UInt8]
    var maxDepth = 64, maxNodes = 32768
    var position = 0, nodes = 0
    mutating func whitespace() {
      while position < bytes.count && [9,10,13,32].contains(bytes[position]) { position += 1 }
    }
    mutating func take(_ byte: UInt8) -> Bool {
      guard position < bytes.count, bytes[position] == byte else { return false }
      position += 1; return true
    }
    mutating func string() throws -> Range<Int> {
      let start = position
      guard take(34) else { throw NativeSessionPersistenceError.invalidMetadataJSON }
      var escaped = false
      while position < bytes.count {
        let byte = bytes[position]; position += 1
        if escaped { escaped = false; continue }
        if byte == 92 { escaped = true; continue }
        if byte == 34 {
          let range = start..<position
          // Strictly validates UTF-8, escapes and surrogate pairs; string data
          // is bounded by the envelope, and is never used as an arbitrary key.
          guard (try? JSONDecoder().decode(String.self, from: Data(bytes[range]))) != nil else {
            throw NativeSessionPersistenceError.invalidMetadataJSON
          }
          return range
        }
        guard byte >= 32 else { throw NativeSessionPersistenceError.invalidMetadataJSON }
      }
      throw NativeSessionPersistenceError.invalidMetadataJSON
    }
    mutating func value(depth: Int = 0) throws -> Value {
      try Task.checkCancellation(); nodes += 1
      guard depth <= maxDepth, nodes <= maxNodes else { throw NativeSessionPersistenceError.limitExceeded }
      whitespace(); let start = position
      guard position < bytes.count else { throw NativeSessionPersistenceError.invalidMetadataJSON }
      if take(123) {
        var members: [Member] = [], keys = Set<NativeBrowserSessionKey>()
        whitespace()
        if take(125) { return .object(start..<position, members) }
        while true {
          whitespace(); let memberStart = position, keyRange = try string()
          let key = NativeBrowserSessionKey(try JSONDecoder().decode(String.self, from: Data(bytes[keyRange])))
          guard keys.insert(key).inserted else { throw NativeSessionPersistenceError.ambiguousMetadataKey }
          whitespace(); guard take(58) else { throw NativeSessionPersistenceError.invalidMetadataJSON }
          let child = try value(depth: depth + 1)
          members.append(.init(key: key, span: memberStart..<position, value: child))
          whitespace()
          if take(125) { return .object(start..<position, members) }
          guard take(44) else { throw NativeSessionPersistenceError.invalidMetadataJSON }
        }
      }
      if take(91) {
        var children: [Value] = []
        whitespace()
        if take(93) { return .array(start..<position, children) }
        while true {
          children.append(try value(depth: depth + 1)); whitespace()
          if take(93) { return .array(start..<position, children) }
          guard take(44) else { throw NativeSessionPersistenceError.invalidMetadataJSON }
        }
      }
      if bytes[position] == 34 { return .other(try string()) }
      for literal in ["true","false","null"] {
        let token = Array(literal.utf8)
        if bytes[position...].starts(with: token) {
          position += token.count; return .other(start..<position)
        }
      }
      _ = take(45)
      if !take(48) {
        guard position < bytes.count, (49...57).contains(bytes[position]) else {
          throw NativeSessionPersistenceError.invalidMetadataJSON
        }
        position += 1
        while position < bytes.count && (48...57).contains(bytes[position]) { position += 1 }
      }
      if take(46) { try digits() }
      if take(101) || take(69) { if !take(43) { _ = take(45) }; try digits() }
      return .other(start..<position)
    }
    mutating func digits() throws {
      let start = position
      while position < bytes.count && (48...57).contains(bytes[position]) { position += 1 }
      guard position > start else { throw NativeSessionPersistenceError.invalidMetadataJSON }
    }
  }
  let bytes: [UInt8]
  let root: Value
  let maximumBytes: Int
  init(_ raw: String?, maximumBytes: Int = 4 * 1024 * 1024, maxDepth: Int = 64, maxNodes: Int = 32768) throws {
    let raw = raw ?? "{}"
    guard raw.utf8.count <= maximumBytes else { throw NativeSessionPersistenceError.limitExceeded }
    self.maximumBytes = maximumBytes
    var parser = Parser(bytes: Array(raw.utf8), maxDepth: maxDepth, maxNodes: maxNodes)
    root = try parser.value(); parser.whitespace()
    guard parser.position == parser.bytes.count else { throw NativeSessionPersistenceError.invalidMetadataJSON }
    bytes = parser.bytes
  }
  func raw(_ range: Range<Int>) -> String { String(decoding: bytes[range], as: UTF8.self) }
  func replacing(_ value: Value, fields: [String: String?]) throws -> String {
    guard case let .object(_, members) = value else {
      if fields.values.allSatisfy({ $0 == nil }) { return raw(value.range) }
      throw NativeSessionPersistenceError.nonObjectMetadata
    }
    var result: [String] = [], seen = Set<NativeBrowserSessionKey>()
    for member in members {
      seen.insert(member.key)
      if let entry = fields.first(where: { NativeBrowserSessionKey($0.key) == member.key }) {
        if let replacement = entry.value {
          result.append(try Self.json(entry.key) + ":" + replacement)
        }
      } else { result.append(raw(member.span)) }
    }
    for key in fields.keys.sorted() where !seen.contains(NativeBrowserSessionKey(key)) {
      if let replacement = fields[key] ?? nil { result.append(try Self.json(key) + ":" + replacement) }
    }
    let output = "{" + result.joined(separator: ",") + "}"
    guard output.utf8.count <= maximumBytes else { throw NativeSessionPersistenceError.limitExceeded }
    return output
  }
  func applying(radius fields: [String: String?], rootFields: [String: String?] = [:]) throws -> String? {
    guard case let .object(_, members) = root else {
      if fields.values.allSatisfy({ $0 == nil }) && rootFields.values.allSatisfy({ $0 == nil }) {
        return raw(root.range)
      }
      throw NativeSessionPersistenceError.nonObjectMetadata
    }
    let existing = members.first(where: { $0.key == NativeBrowserSessionKey("radius") })?.value
    let radius: String
    if let existing { radius = try replacing(existing, fields: fields) }
    else { radius = try NativeSessionMetadata(nil).replacing(.object(0..<2, []), fields: fields) }
    var changes = rootFields
    changes["radius"] = .some(radius == "{}" ? nil : radius)
    let result = try replacing(root, fields: changes)
    return result == "{}" ? nil : result
  }
  static func json<T: Encodable>(_ value: T) throws -> String {
    let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys,.withoutEscapingSlashes]
    return String(decoding: try encoder.encode(value), as: UTF8.self)
  }
}
