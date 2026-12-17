import Foundation

/// Normalize once per catalog publication. Match only intentionally searchable
/// fields, never opaque identifiers, menu categories or URL paths.
struct RadiusPaletteSearch: Equatable, Sendable {
  private struct Entry: Equatable, Sendable {
    let row: RadiusNativeOmniboxSuggestion
    let title: String
    let aliases: [String]
    let titleWords: [String]
    let words: [String]
    let destination: Bool

    init(_ item: RadiusNativeOmniboxSuggestion) {
      row = item
      title = normalize(item.title)
      aliases = (item.actionKeywords ?? []).map(normalize).filter { !$0.isEmpty }
      titleWords = title.split(separator: " ").map(String.init)
      words = titleWords + aliases.flatMap { $0.split(separator: " ").map(String.init) }
      destination = item.actionId?.hasPrefix("palette.tab:") == true ||
        item.actionId?.hasPrefix("palette.space:") == true
    }

    func score(_ query: String, terms: [String]) -> Int? {
      if title == query { return 100 }
      // A hostname alone should switch tabs, never toggle the current page.
      if row.actionId == "palette.mute" || row.actionId == "palette.unmute" {
        guard terms.contains(where: { titleWords.first?.hasPrefix($0) == true ||
          row.actionId == "palette.mute" && "silence".hasPrefix($0) || $0 == "tab" }) else { return nil }
      }
      if aliases.contains(query) { return 97 }
      if row.actionDisabledReason != nil { return nil }
      if title.hasPrefix(query) { return 90 }
      if terms.allSatisfy({ term in titleWords.contains { $0 == term } }) { return 86 }
      if terms.allSatisfy({ term in titleWords.contains { $0.hasPrefix(term) } }) { return 82 }
      if aliases.contains(where: { $0.hasPrefix(query) }) { return 78 }
      if terms.allSatisfy({ term in words.contains { $0.hasPrefix(term) } }) { return 74 }
      // Never let an accidental typo or an interior substring trigger Close.
      if row.actionId == "tabs.close" || row.actionId == "palette.close-pane" ||
        row.actionId == "palette.close-others" || row.actionId == "palette.unpin" { return nil }
      if terms.allSatisfy({ term in words.contains { word in
        word.hasPrefix(term) || (term.count >= 3 && word.contains(term))
      } }) { return 60 }
      if terms.count == 1 && query.count >= 3 && String(titleWords.compactMap(\.first)) == query { return 55 }
      guard terms.count <= 6, terms.allSatisfy({ $0.utf8.count <= 32 }) else { return nil }
      var corrected = false
      for term in terms where !words.contains(where: { $0.hasPrefix(term) }) {
        guard !corrected, term.count >= 4, words.contains(where: { Self.near(term, $0) }) else { return nil }
        corrected = true
      }
      return 40
    }

    /// One missing, extra, substituted or transposed character. Also accept
    /// tightly spaced abbreviations such as "trml" without scanning long titles.
    private static func near(_ term: String, _ word: String) -> Bool {
      guard word.utf8.count <= 64, word.count >= 4 else { return false }
      let a = Array(term), b = Array(word)
      if abs(a.count - b.count) <= 1 {
        let i = zip(a, b).prefix(while: { $0 == $1 }).count
        if i == min(a.count, b.count) { return true }
        if a.count != b.count {
          return a.dropFirst(i + (a.count > b.count ? 1 : 0)) == b.dropFirst(i + (b.count > a.count ? 1 : 0))
        }
        if a.dropFirst(i + 1) == b.dropFirst(i + 1) { return true }
        if i + 1 < a.count && a[i] == b[i + 1] && a[i + 1] == b[i] &&
          a.dropFirst(i + 2) == b.dropFirst(i + 2) { return true }
      }
      guard a.first == b.first, b.count > a.count, b.count <= a.count + 4 else { return false }
      var index = 0
      for c in b where c == a[index] {
        index += 1
        if index == a.count { return true }
      }
      return false
    }
  }

  private static func normalize(_ text: String) -> String {
    text.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive],
      locale: Locale(identifier: "en_US_POSIX"))
      .split(whereSeparator: { $0.isWhitespace || $0.isPunctuation }).joined(separator: " ")
  }

  // Keep the command bound independent of the larger destination index.
  static func catalog(_ rows: [RadiusNativeOmniboxSuggestion]) -> [RadiusNativeOmniboxSuggestion] {
    var commands = 0, destinations = 0
    return rows.filter { row in
      guard row.isCommandAction else { return false }
      if row.actionId?.hasPrefix("palette.tab:") == true || row.actionId?.hasPrefix("palette.space:") == true {
        destinations += 1
        return destinations <= 2048
      }
      commands += 1
      return commands <= RadiusNativeOmniboxSession.maximumActions
    }
  }

  private let entries: [Entry]
  init(_ rows: [RadiusNativeOmniboxSuggestion]) {
    var seen = Set<String>()
    entries = rows.filter { seen.insert($0.actionId ?? $0.id).inserted }.map(Entry.init)
  }

  func isWeak(_ row: RadiusNativeOmniboxSuggestion, for input: String) -> Bool {
    let query = Self.normalize(input)
    guard !query.isEmpty else { return false }
    let score = Entry(row).score(query, terms: query.split(separator: " ").map(String.init))
    return (score ?? 0) < 70
  }

  func matches(_ input: String, limit: Int) -> [RadiusNativeOmniboxSuggestion] {
    let query = Self.normalize(input)
    if query.isEmpty {
      guard input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
      return Array(entries.lazy.filter { !$0.destination && $0.row.actionDisabledReason == nil }.prefix(limit).map(\.row))
    }
    if input.lowercased().hasPrefix("https://") || input.lowercased().hasPrefix("http://") { return [] }
    let terms = query.split(separator: " ").map(String.init)
    var bands: [Int: [RadiusNativeOmniboxSuggestion]] = [:]
    for entry in entries {
      guard let score = entry.score(query, terms: terms) else { continue }
      bands[score, default: []].append(entry.row)
    }
    return Array(bands.keys.sorted(by: >).flatMap { bands[$0] ?? [] }.prefix(limit))
  }
}
