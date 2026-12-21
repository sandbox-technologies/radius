import Foundation
import ElectronBrowser

/// Immutable policy loaded from Radius's existing surfaces.json bytes by the
/// native application owner. No hard-coded extension identity or profile IO.
/// Decode once on a configuration worker before composing window services.
public struct NativeSessionSurfacePolicy: Sendable {
  public struct CoreSurface: Encodable, Sendable {
    public let schemaVersion = 1
    public let extensionId: String
    public let surfaceName: String
    public let url: String
  }
  public let extensionID: String
  private let paths: [String: String]
  private static let aliases = Set(["chat","newtab","terminal","diffs","files","project-settings"])
  public init(manifestData: Data) throws {
    struct Manifest: Decodable {
      struct Extension: Decodable { let id: String }
      struct Surface: Decodable { let name: String; let path: String }
      let schemaVersion: Int; let `extension`: Extension; let surfaces: [Surface]
    }
    guard manifestData.count <= 256 * 1024,
          let value = try? JSONDecoder().decode(Manifest.self, from: manifestData),
          value.schemaVersion == 1, value.extension.id.utf8.count == 32,
          value.extension.id.utf8.allSatisfy({ (97...112).contains($0) }),
          (1...64).contains(value.surfaces.count) else { throw NativeSessionPersistenceError.invalidSurfaceManifest }
    var paths: [String: String] = [:], seenPaths = Set<String>()
    for surface in value.surfaces {
      let path = surface.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
      guard !surface.name.isEmpty, surface.name.utf8.allSatisfy({ (97...122).contains($0) || $0 == 45 }),
            !path.isEmpty, !path.contains(".."), !path.contains("?"), !path.contains("#"),
            paths[surface.name] == nil, seenPaths.insert(path).inserted else {
        throw NativeSessionPersistenceError.invalidSurfaceManifest
      }
      paths[surface.name] = path
    }
    guard Self.aliases.isSubset(of: Set(paths.keys)) else { throw NativeSessionPersistenceError.invalidSurfaceManifest }
    extensionID = value.extension.id; self.paths = paths
  }
  private func parsed(_ raw: String) -> URLComponents? {
    guard var url = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
          let scheme = url.scheme else { return nil }
    url.scheme = scheme.lowercased()
    return url
  }
  private func suffix(_ url: URLComponents) -> String {
    (url.percentEncodedQuery.map { "?" + $0 } ?? "") +
    (url.percentEncodedFragment.map { "#" + $0 } ?? "")
  }
  private func root(_ url: URLComponents) -> Bool { url.percentEncodedPath.isEmpty || url.percentEncodedPath == "/" }
  private func aliased(_ scheme: String, _ url: URLComponents) -> String {
    scheme + "://" + (url.percentEncodedHost ?? "") + (url.port.map { ":\($0)" } ?? "") +
    url.percentEncodedPath + suffix(url)
  }
  private func surface(_ url: URLComponents) -> String? {
    if url.scheme == "radius", root(url), let host = url.host, paths[host] != nil { return host }
    if url.scheme == "chrome-extension", url.host == extensionID {
      let path = url.percentEncodedPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
      return paths.first(where: { $0.value == path })?.key
    }
    return nil
  }
  private func formDecode(_ raw: Substring) -> String {
    let bytes = Array(raw.utf8)
    var decoded: [UInt8] = [], index = 0
    func hex(_ byte: UInt8) -> UInt8? {
      if (48...57).contains(byte) { return byte - 48 }
      if (65...70).contains(byte) { return byte - 55 }
      if (97...102).contains(byte) { return byte - 87 }
      return nil
    }
    while index < bytes.count {
      if bytes[index] == 43 { decoded.append(32); index += 1 }
      else if bytes[index] == 37, index + 2 < bytes.count,
              let high = hex(bytes[index+1]), let low = hex(bytes[index+2]) {
        decoded.append(high * 16 + low); index += 3
      } else { decoded.append(bytes[index]); index += 1 }
    }
    // URLSearchParams uses forgiving UTF-8 decoding, not decodeURIComponent's
    // all-or-nothing behavior on malformed byte sequences.
    return String(decoding: decoded, as: UTF8.self)
  }
  private func parameters(_ url: URLComponents) -> [(String,String)] {
    var values: [(String,String)] = []
    for item in (url.percentEncodedQuery ?? "").split(separator: "&", omittingEmptySubsequences: true) {
      let parts = item.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
      if let key = parts.first { values.append((formDecode(key),parts.count == 2 ? formDecode(parts[1]) : "")) }
    }
    return values
  }
  private func query(_ name: String, in url: URLComponents) -> String? {
    parameters(url).first(where: { NativeBrowserSessionKey($0.0) == NativeBrowserSessionKey(name) })?.1
  }
  private func rebuiltSuffix(_ url: URLComponents) -> String {
    // Radius builders copy URLSearchParams through set(): repeated names keep
    // their original position but use the last value, then form-encode once.
    var positions: [NativeBrowserSessionKey:Int] = [:], values: [(String,String)] = []
    for pair in parameters(url) {
      let key = NativeBrowserSessionKey(pair.0)
      if let index = positions[key] { values[index].1 = pair.1 }
      else { positions[key] = values.count; values.append(pair) }
    }
    let query = values.map { formEncode($0.0) + "=" + formEncode($0.1) }.joined(separator:"&")
    let fragment = url.percentEncodedFragment ?? ""
    return (query.isEmpty ? "" : "?" + query) + (fragment.isEmpty ? "" : "#" + fragment)
  }
  private func newtab(_ url: URLComponents) -> Bool {
    guard root(url) else { return false }
    if url.scheme == "chrome" { return url.host == "newtab" || url.host == "new-tab-page" }
    return url.scheme == "radius" && (url.host == "newtab" || url.host == "new-tab-page" ||
      (url.host == "chat" && query("id", in: url) == nil))
  }
  /// Saved history uses the same portable aliases as the current Radius store.
  /// It is saved-data rewriting, never a live navigation or URL repair.
  public func portableURL(_ raw: String) -> String {
    let input = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let url = parsed(input) else { return input }
    if let name = surface(url), Self.aliases.contains(name) { return "radius://\(name)/" + suffix(url) }
    if newtab(url) { return "radius://chat/" + suffix(url) }
    if url.scheme == "chrome" {
      if url.host == "downloads", root(url) { return "chrome://downloads" + suffix(url) }
      return aliased("radius",url)
    }
    if url.scheme == "radius", url.host == "downloads",
       root(url) || url.percentEncodedPath == "/index.html" { return "chrome://downloads" + suffix(url) }
    if url.scheme == "radius" { return aliased("radius",url) }
    return input
  }
  public func isChatPage(_ raw: String) -> Bool {
    guard let url = parsed(raw) else { return false }
    return surface(url) == "chat" || (url.scheme == "radius" && url.host == "chat")
  }
  public func chatConversationID(_ raw: String) -> String? {
    guard isChatPage(raw), let url = parsed(raw), let id = query("id", in: url)?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty else { return nil }
    return id
  }
  private func formEncode(_ raw: String) -> String {
    raw.utf8.map { byte in
      if (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) || [42,45,46,95].contains(byte) {
        return String(UnicodeScalar(byte))
      }
      return byte == 32 ? "+" : String(format: "%%%02X", byte)
    }.joined()
  }
  private func localFile(_ input: String) -> String? {
    let url = parsed(input)
    var encodedPath: String
    if input.hasPrefix("/") { encodedPath = input }
    else if let url, url.scheme == "file" { encodedPath = url.percentEncodedPath }
    else if let url, url.scheme == "chrome-extension", url.host == extensionID {
      let decoded = url.percentEncodedPath.removingPercentEncoding ?? url.percentEncodedPath
      guard decoded != "/pages", !decoded.hasPrefix("/pages/") else { return nil }
      encodedPath = url.percentEncodedPath
    } else { return nil }
    guard encodedPath.hasPrefix("/") else { return nil }
    func positive(_ value: String?) -> String? {
      guard let value else { return nil }
      let text = value.trimmingCharacters(in:.whitespacesAndNewlines).lowercased()
      let numeric: Double?
      if let radix: Int = text.hasPrefix("0x") ? 16 : text.hasPrefix("0b") ? 2 : text.hasPrefix("0o") ? 8 : nil {
        numeric = UInt64(text.dropFirst(2),radix:radix).map { Double($0) }
      } else { numeric = Double(text) }
      guard let number = numeric, number.isFinite, number.rounded() == number,
            number > 0, number <= 9_007_199_254_740_991 else { return nil }
      return String(format: "%.0f", number)
    }
    var line: String?, column: String?
    // Routing colons are split before percent decoding; encoded filename
    // colons remain filename data, not line/column routing.
    let parts = encodedPath.split(separator: ":", omittingEmptySubsequences: false)
    func digits(_ s: Substring) -> Bool { !s.isEmpty && s.utf8.allSatisfy({ (48...57).contains($0) }) }
    if parts.count >= 3, digits(parts[parts.count-1]), digits(parts[parts.count-2]) {
      line = positive(String(parts[parts.count-2])); column = positive(String(parts.last!))
      encodedPath = parts.dropLast(2).joined(separator: ":")
    } else if parts.count >= 2, digits(parts.last!) {
      line = positive(String(parts.last!)); encodedPath = parts.dropLast().joined(separator: ":")
    }
    if let url {
      line = positive(query("line", in: url)) ?? line
      column = positive(query("column", in: url)) ?? column
    }
    let path = encodedPath.removingPercentEncoding ?? encodedPath
    var query = "path=" + formEncode(path)
    if let line { query += "&line=" + line }
    if let column { query += "&column=" + column }
    return "chrome-extension://\(extensionID)/\(paths["files"]!)?" + query
  }
  public func coreSurface(_ raw: String) -> CoreSurface? {
    let input = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    let resolved: String
    if let file = localFile(input) { resolved = file }
    else if let url = parsed(input) {
      if newtab(url) { resolved = "radius://chat/" + rebuiltSuffix(url) }
      else if url.scheme == "radius", let host = url.host, Self.aliases.contains(host) {
        if host == "files" || host == "project-settings" {
          resolved = "chrome-extension://\(extensionID)/\(paths[host]!)" + rebuiltSuffix(url)
        } else { resolved = "radius://\(host)/" + rebuiltSuffix(url) }
      } else { resolved = url.string ?? input }
    } else { return nil }
    guard let url = parsed(resolved), let name = surface(url) else { return nil }
    return .init(extensionId: extensionID, surfaceName: name, url: resolved)
  }
}
