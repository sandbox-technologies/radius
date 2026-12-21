import XCTest
@testable import RadiusNativeTabs

final class RadiusPaletteSearchTests: XCTestCase {
  private func row(_ id: String, _ title: String, _ keywords: [String] = []) -> RadiusNativeOmniboxSuggestion {
    .init(id: id, title: title, type: "radius-command", actionId: id, actionKeywords: keywords)
  }

  func testRankNamesAliasesAndDomainsWithoutMatchingInternalIDs() {
    let actions = [
      row("tabs.new", "New Chat", ["new tab", "nt"]),
      row("files.picker", "Open File Picker", ["worktree"]),
      row("tabs.split-left", "Add Left Split"),
      row("tabs.split-right", "Add Right Split", ["sr"]),
      row("tabs.reopen-closed", "Reopen Closed Tab", ["restore"]),
      row("app.open-settings", "Settings…", ["preferences"]),
      row("palette.space:hidden-id", "Work"),
      row("palette.tab:017", "Café notes", ["figma.com"]),
      row("palette.tab:018", "Work in progress"),
    ]
    let search = RadiusPaletteSearch(actions)
    func ids(_ q: String) -> [String] { search.matches(q, limit: 512).map(\.id) }
    XCTAssertEqual(ids(""), actions.prefix(6).map(\.id))
    for q in ["palette", "hidden-id", "017", "tabs.new", "x", "weather tomorrow"] {
      XCTAssertTrue(ids(q).isEmpty, q)
    }
    XCTAssertEqual(ids("work").first, "palette.space:hidden-id")
    XCTAssertEqual(ids("file").first, "files.picker")
    XCTAssertEqual(ids("new tab").first, "tabs.new")
    XCTAssertEqual(ids("sr"), ["tabs.split-right"])
    XCTAssertEqual(ids("split right").first, "tabs.split-right")
    XCTAssertEqual(ids("splti"), ["tabs.split-left", "tabs.split-right"])
    XCTAssertEqual(ids("setings").first, "app.open-settings")
    XCTAssertEqual(ids("restore").first, "tabs.reopen-closed")
    XCTAssertEqual(ids("cafe figma").first, "palette.tab:017")
    XCTAssertEqual(ids("FIGMA.com").first, "palette.tab:017")
    XCTAssertEqual(ids("ｃａｆｅ").first, "palette.tab:017")
  }

  func testCatalogRefreshDoesNotRetargetReturn() {
    let a = row("a", "New Chat"), b = row("b", "New Window")
    var session = RadiusNativeOmniboxSession(request: .init(promptId: "test", anchorRect: .init(.zero),
      initialValue: "", actions: [a,b], windowCommandPalette: true, initialActionsMode: true))
    _ = session.edit(displayValue: "new")
    XCTAssertEqual(session.selectedSuggestion?.id, "a")
    XCTAssertTrue(session.apply(.init(suggestions: [], actions: [b,a])))
    XCTAssertEqual(session.selectedSuggestion?.id, "a")
    XCTAssertTrue(session.apply(.init(suggestions: [], actions: [b])))
    XCTAssertNil(session.submitResponse())
  }

  func testWeakMatchesAndUnavailableActionsRequireAChoice() {
    let restore = RadiusNativeOmniboxSuggestion(id: "empty", title: "Reopen Closed Tab", type: "radius-command",
      actionId: "palette.no-closed", actionKeywords: ["restore"], actionDisabledReason: "No closed tabs")
    let commands = [row("split", "Split Right"), restore, row("web", "Search the Web", ["web"])]
    var session = RadiusNativeOmniboxSession(request: .init(promptId: "test", anchorRect: .init(.zero),
      initialValue: "", actions: commands, windowCommandPalette: true, initialActionsMode: true))
    XCTAssertFalse(session.suggestions.contains(restore))
    for q in ["s", "sp", "spl", "splt", "split", "splt", "spl", "sp", "s"] {
      _ = session.edit(displayValue: q)
      XCTAssertEqual(session.suggestions.first?.id, "split", q)
      XCTAssertEqual(session.selectedSuggestion == nil, q == "splt")
    }
    _ = session.edit(displayValue: "splti")
    XCTAssertNil(session.submitResponse())
    _ = session.moveSelection(by: 1)
    XCTAssertEqual(session.selectedSuggestion?.id, "split")
    _ = session.edit(displayValue: "restore")
    XCTAssertEqual(session.suggestions.first, restore)
    XCTAssertNil(session.submitResponse())
  }

  func testLargeCatalogSearchesBeyondTheVisiblePage() {
    let tabs = (1...600).map { row("palette.tab:\($0)", "Document \($0)") }
    let commands = [row("palette.mute", "Mute Tab", ["mute github.com"]), row("palette.unpin", "Unpin Tab")]
    var session = RadiusNativeOmniboxSession(request: .init(promptId: "large", anchorRect: .init(.zero),
      initialValue: "", actions: commands + tabs, windowCommandPalette: true, initialActionsMode: true))
    _ = session.edit(displayValue: "document 599")
    XCTAssertEqual(session.selectedSuggestion?.id, "palette.tab:599")
    _ = session.edit(displayValue: "document")
    XCTAssertLessThanOrEqual(session.suggestions.count, 512)
    _ = session.edit(displayValue: "mute github")
    XCTAssertEqual(session.selectedSuggestion?.id, "palette.mute")
    for q in ["github", "pin", "https://github.com"] {
      _ = session.edit(displayValue: q)
      XCTAssertNil(session.selectedSuggestion, q)
    }
  }
}
