import Foundation

public struct RadiusNativeOmniboxActionPresentation: Equatable, Sendable {
  public let index: Int
  public let title: String
  public let isSwitchToTab: Bool
}

public enum RadiusNativeOmniboxRowIcon: Equatable, Sendable {
  case faviconDataURI(String, fallbackSystemSymbol: String)
  case systemSymbol(String)
  case fileType(RadiusNativeFileIcon)
  case projectFolder
  case terminal
  case none
}

public struct RadiusNativeOmniboxRowPresentation: Equatable, Sendable {
  public let title: String
  public let subtitle: String
  public let affordance: String
  public let actions: [RadiusNativeOmniboxActionPresentation]
  public let icon: RadiusNativeOmniboxRowIcon
  public let isTailSuggestion: Bool
  public let isAnswer: Bool
  public let isEntity: Bool
  public let isSearch: Bool
  public let isDeletable: Bool
  public let contentsPrefix: String

  public init(suggestion: RadiusNativeOmniboxSuggestion, commandHeld: Bool = false) {
    let normalizedType = suggestion.type?.lowercased() ?? ""
    isTailSuggestion = normalizedType == "search-suggest-tail"
    isAnswer =
      (suggestion.answerType ?? 0) > 0
      || !(suggestion.answerHeadline?.isEmpty ?? true)
      || !(suggestion.answerSubhead?.isEmpty ?? true)
    isEntity =
      normalizedType.contains("entity")
      || !(suggestion.entityId?.isEmpty ?? true)
    isSearch =
      normalizedType.contains("search")
      && !normalizedType.contains("history")
      && !normalizedType.contains("bookmark")
      && !normalizedType.contains("url")
      && !normalizedType.contains("current-page")

    let preferredTitle =
      Self.nonempty(suggestion.answerHeadline)
      ?? Self.nonempty(suggestion.title)
      ?? suggestion.url
    title = preferredTitle
    let preferredSubtitle =
      isAnswer
      ? Self.nonempty(suggestion.answerSubhead) ?? Self.nonempty(suggestion.subtitle)
      : Self.nonempty(suggestion.subtitle)
    subtitle =
      (suggestion.isCommandAction && !suggestion.isActionsEmptyState &&
        suggestion.actionId?.hasPrefix("files.") != true && suggestion.actionId?.hasPrefix("palette.") != true)
        || isTailSuggestion || preferredSubtitle == preferredTitle
      ? ""
      : preferredSubtitle ?? ""
    contentsPrefix = suggestion.contentsPrefix ?? ""

    if suggestion.hasTakeoverAction == true || isTailSuggestion {
      actions = []
    } else {
      actions = (suggestion.actionHints ?? []).enumerated().compactMap { index, rawTitle in
        let title = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return nil }
        return RadiusNativeOmniboxActionPresentation(
          index: index,
          title: title,
          isSwitchToTab: suggestion.actionIsSwitchToTab(at: index)
        )
      }.prefix(7).map { $0 }
    }

    if isTailSuggestion || (!actions.isEmpty && suggestion.isOpenTabSuggestion) {
      affordance = ""
    } else {
      affordance =
        (suggestion.isPaletteAction && ["new-terminal", "new-chat", "new-chat-in-group",
          "new-terminal-in-group", "new-tab-in-group"].contains(suggestion.paletteAction ?? "") &&
          suggestion.affordance != nil && commandHeld ? "Split right" : Self.nonempty(suggestion.affordance))
        ?? (actions.isEmpty
          ? (suggestion.actionHints ?? []).lazy.compactMap(Self.nonempty).first
          : nil)
        ?? ""
    }
    isDeletable = suggestion.deletable == true && !isTailSuggestion

    let fallbackSystemSymbol = Self.systemSymbol(
      suggestion: suggestion,
      title: preferredTitle,
      isAnswer: isAnswer,
      isEntity: isEntity,
      isSearch: isSearch
    )
    if isTailSuggestion {
      icon = .none
    } else if suggestion.isCommandAction, let actionId = suggestion.actionId,
      actionId.hasPrefix("files.open:") {
      icon = .fileType(.resolve(path: String(actionId.dropFirst("files.open:".count))))
    } else if suggestion.isCommandAction, suggestion.actionId == "files.workspace" {
      icon = .projectFolder
    } else if suggestion.isPaletteAction && ["new-terminal", "new-terminal-in-group"].contains(suggestion.paletteAction ?? "") {
      icon = .terminal
    } else if let favicon = Self.nonempty(suggestion.faviconDataUri) {
      icon = .faviconDataURI(favicon, fallbackSystemSymbol: fallbackSystemSymbol)
    } else {
      icon = .systemSymbol(fallbackSystemSymbol)
    }
  }

  private static func nonempty(_ value: String?) -> String? {
    guard let value else { return nil }
    return value.isEmpty ? nil : value
  }

  private static func systemSymbol(
    suggestion: RadiusNativeOmniboxSuggestion,
    title: String,
    isAnswer: Bool,
    isEntity: Bool,
    isSearch: Bool
  ) -> String {
    if suggestion.isCommandAction {
      switch suggestion.actionId {
      case "tabs.search.select", "tabs.search.restore-tab": return "globe"
      case "tabs.search.restore-tabGroup": return "rectangle.stack"
      case "tabs.search.restore-window": return "macwindow"
      case "tabs.search.more": return "ellipsis"
      case "tabs.search.history": return "clock.arrow.circlepath"
      case "tabs.search.bookmarks": return "bookmark"
      default: break
      }
      if suggestion.subaction != nil { return "folder" }
      return RadiusNativeActionIcons.symbol(for: suggestion.actionId)
    }
    if suggestion.isPaletteAction {
      switch suggestion.paletteAction {
      case "new-tab-in-group": return "folder.badge.plus"
      case "new-terminal", "new-terminal-in-group": return "terminal"
      case "new-chat", "new-chat-in-project", "new-chat-in-group": return "bubble.left"
      case "contact-team": return "ellipsis.bubble"
      default: break
      }
    }
    let shortcut = nonempty(suggestion.keyword) ?? title
    let normalized = shortcut.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if normalized.hasPrefix("@bookmark") { return "bookmark" }
    if normalized.hasPrefix("@history") { return "clock.arrow.circlepath" }
    if normalized.hasPrefix("@tabs") { return "rectangle.stack" }
    if normalized.hasPrefix("@page") { return "doc.text.magnifyingglass" }
    if normalized.hasPrefix("@ask") || normalized.hasPrefix("@gemini") { return "sparkles" }
    if isAnswer { return "info.circle" }
    if isEntity { return "person.crop.square" }
    if isSearch { return "magnifyingglass" }
    return "globe"
  }
}

/// Presentation grouping never reorders provider-ranked results or adds a
/// selectable row. Existing explicit section titles remain authoritative.
enum RadiusNativeOmniboxPaletteOrganization {
  static func category(_ suggestion: RadiusNativeOmniboxSuggestion) -> String {
    if suggestion.isCommandAction {
      if suggestion.actionId?.hasPrefix("files.") == true { return "Files" }
      if suggestion.actionId?.hasPrefix("tabs.") == true { return "Tabs" }
      return "Commands"
    }
    if suggestion.isPaletteAction { return "Suggested Actions" }
    if suggestion.isOpenTabSuggestion { return "Open Tabs" }
    let type = suggestion.type?.lowercased() ?? ""
    if type.contains("bookmark") { return "Bookmarks" }
    if type.contains("history") { return "History" }
    return "Suggestions"
  }

  static func headings(_ suggestions: [RadiusNativeOmniboxSuggestion]) -> [String?] {
    let isSuggestedPalette = suggestions.contains { $0.isPaletteAction && !$0.isCommandAction }
    var previous: String?
    return suggestions.map { suggestion in
      let category = isSuggestedPalette && !suggestion.isPaletteAction ? "Suggested Sites" : category(suggestion)
      defer { previous = category }
      return suggestion.sectionTitle ?? (previous != category ? category : nil)
    }
  }

  static func kind(_ suggestion: RadiusNativeOmniboxSuggestion) -> String {
    if suggestion.isCommandAction { return suggestion.subaction != nil ? "Folder" : "Command" }
    switch suggestion.paletteAction {
    case "new-terminal", "new-terminal-in-group": return "Terminal"
    case "new-chat", "new-chat-in-group", "new-chat-in-project": return "Chat"
    case "contact-team": return "Support"
    default: return "Tab"
    }
  }
}

/// Headings are not result rows: arrow keys never land on them.
struct RadiusNativeOmniboxTabSearchLayout {
  let rows: [CGRect]
  let headings: [CGRect?]
  let height: CGFloat
  init(suggestions: [RadiusNativeOmniboxSuggestion], width: CGFloat, commandPalette: Bool = true, compactCommands: Bool = false, sectionTitles: [String?]? = nil) {
    // Sections add headings, not a second density. Use the same selectable
    // rows and spacing as Files and every other action in this picker.
    let rowHeight = compactCommands ? RadiusNativeOmniboxPanelLayout.commandRowHeight : commandPalette ? RadiusNativeOmniboxPanelLayout.paletteRowHeight : RadiusNativeOmniboxPanelLayout.rowHeight
    let rowPitch = compactCommands ? RadiusNativeOmniboxPanelLayout.commandRowHeight : commandPalette ? RadiusNativeOmniboxPanelLayout.paletteRowPitch : RadiusNativeOmniboxPanelLayout.rowPitch
    var y: CGFloat = 0
    var rows: [CGRect] = []
    var headings: [CGRect?] = []
    for (index, suggestion) in suggestions.enumerated() {
      if let title = sectionTitles.map({ $0[index] }) ?? suggestion.sectionTitle {
        let height: CGFloat = title.isEmpty ? 9 : 24
        headings.append(CGRect(x: 12, y: y, width: max(0, width - 24), height: height))
        y += height
      } else { headings.append(nil) }
      rows.append(CGRect(x: 0, y: y, width: width, height: rowHeight))
      y += rowPitch
    }
    self.rows = rows; self.headings = headings; height = y
  }
}
