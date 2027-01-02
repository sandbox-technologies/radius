import Foundation

public enum RadiusNativeShellStrings {
  private static let lock = NSLock()
  private static var values: [String: String] = [:]

  public static func update(_ next: [String: String]) {
    guard !next.isEmpty else { return }
    lock.lock()
    values = next
    lock.unlock()
  }

  public static func text(_ key: String, fallback: String, in map: [String: String]? = nil) -> String {
    if let value = map?[key], !value.isEmpty {
      return value
    }
    lock.lock()
    let resolved = values[key]
    lock.unlock()
    if let resolved, !resolved.isEmpty {
      return resolved
    }
    return fallback
  }

  public static func displayTabTitle(_ rawTitle: String, in map: [String: String]? = nil) -> String {
    let trimmed = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty || trimmed == "New Tab" {
      return text("newTab", fallback: "New Tab", in: map)
    }
    if trimmed == "New Chat" {
      return text("newChat", fallback: "New Chat", in: map)
    }
    return rawTitle
  }
}
