import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSidebarPageActionInteractionTests: XCTestCase {
  private func buttons(_ view: NSView) -> [NSButton] {
    view.subviews.flatMap { child in (child as? NSButton).map { [$0] } ?? buttons(child) }
  }
  private func presentation(_ extensionID: String = "first") -> RadiusNativeSinglePaneLayout {
    .init(enabled: true, targetWebContentsId: 1, extensionToolbarVisible: true,
      extensionActions: [.init(extensionId: extensionID, title: extensionID)])
  }

  func testOldMenuButtonsCannotInvokeTheNewSession() throws {
    let menu = RadiusNativeSidebarPageActions()
    var actions: [RadiusNativeSidebarPageAction] = []
    let first = menu.makeContent(presentation: presentation(), dark: false, onAction: { actions.append($0) })
    let stale = try XCTUnwrap(buttons(first.view).first { $0.title == "first" })
    let second = menu.makeContent(presentation: presentation("second"), dark: false, onAction: { actions.append($0) })
    stale.performClick(nil)
    XCTAssertEqual(actions, [], "A queued click from a dismissed menu must not consume the new menu's callback")
    try XCTUnwrap(buttons(second.view).first { $0.title == "second" }).performClick(nil)
    XCTAssertEqual(actions, [.extensionAction("second")])
  }

  func testEveryDismissalResolvesOnceIncludingReplacedUnshownContent() throws {
    let menu = RadiusNativeSidebarPageActions()
    var closes: [Int] = []
    _ = menu.makeContent(presentation: presentation(), dark: false, onAction: { _ in }, onClose: { closes.append(1) })
    let second = menu.makeContent(presentation: presentation(), dark: false, onAction: { _ in }, onClose: { closes.append(2) })
    XCTAssertEqual(closes, [1])
    try XCTUnwrap(buttons(second.view).first { $0.title == "first" }).performClick(nil)
    menu.dismiss(); menu.dismiss()
    XCTAssertEqual(closes, [1, 2])
  }

  func testDisabledActionCannotInvokeThroughProgrammaticActionDelivery() throws {
    let menu = RadiusNativeSidebarPageActions()
    var actions: [RadiusNativeSidebarPageAction] = []
    let content = menu.makeContent(presentation: .init(enabled: true, targetWebContentsId: 1,
      extensionToolbarVisible: true, extensionActions: [.init(extensionId: "disabled", title: "Disabled", enabled: false)]),
      dark: false, onAction: { actions.append($0) })
    let disabled = try XCTUnwrap(buttons(content.view).first { $0.title == "Disabled" })
    _ = disabled.sendAction(try XCTUnwrap(disabled.action), to: disabled.target)
    XCTAssertTrue(actions.isEmpty)
  }

  func testAllAvailableActionsProduceTheirDistinctSemanticIntentOnce() throws {
    let expected: [(String, RadiusNativeSidebarPageAction)] = [
      ("Share", .share), ("Copy Link", .copyLink), ("Split", .split), ("Extension", .extensionAction("id")),
      ("Manage Extensions…", .manageExtensions), ("Manage", .manageExtensions), ("Bookmark Page…", .bookmark)
    ]
    for (label, action) in expected {
      let menu = RadiusNativeSidebarPageActions()
      var actions: [RadiusNativeSidebarPageAction] = []
      let content = menu.makeContent(presentation: .init(enabled: true, targetWebContentsId: 1,
        extensionToolbarVisible: true, extensionActions: [.init(extensionId: "id", title: "Extension")],
        terminalActionVisible: true, terminalActionEnabled: true, diffActionVisible: true, diffActionEnabled: true,
        pwaInstallActionVisible: true, pwaInstallActionEnabled: true,
        bookmarkActionVisible: true, bookmarkActionEnabled: true, siteMenuVisible: true, siteActionEnabled: true),
        dark: false, onAction: { actions.append($0) })
      let button = try XCTUnwrap(buttons(content.view).first { $0.title == label }, label)
      XCTAssertEqual(buttons(content.view).count, 7, "Only the Extensions header action is added, not Settings actions")
      if label == "Manage" { XCTAssertNil(button.image) }
      else { XCTAssertNotNil(button.image, "Tile actions keep their native icons: \(label)") }
      button.performClick(nil); button.performClick(nil)
      XCTAssertEqual(actions, [action], label)
    }
  }

  func testQuickBookmarkReflectsSavedStateAndPreservesDisabledCapability() throws {
    for bookmarked in [false, true] {
      for enabled in [false, true] {
        let menu = RadiusNativeSidebarPageActions()
        var actions: [RadiusNativeSidebarPageAction] = []
        let content = menu.makeContent(presentation: .init(enabled: true, targetWebContentsId: 1,
          bookmarkActionVisible: true, bookmarkActionEnabled: enabled, bookmarkActionBookmarked: bookmarked),
          dark: bookmarked, onAction: { actions.append($0) })
        let allButtons = buttons(content.view)
        let bookmark = try XCTUnwrap(allButtons.first { $0.accessibilityIdentifier() == "radius.page-actions.bookmark-page" })
        XCTAssertTrue(allButtons[3] === bookmark)
        XCTAssertEqual(bookmark.imagePosition, .imageOnly)
        XCTAssertNotNil(bookmark.image)
        XCTAssertEqual(bookmark.accessibilityLabel(), bookmarked ? "Edit Bookmark…" : "Bookmark Page…")
        XCTAssertEqual(RadiusNativeTooltip.content(for: bookmark)?.title, bookmark.accessibilityLabel())
        XCTAssertEqual(bookmark.accessibilityValue() as? String, bookmarked ? "Bookmarked" : "Not bookmarked")
        XCTAssertEqual(bookmark.isEnabled, enabled)
        bookmark.performClick(nil)
        _ = bookmark.sendAction(try XCTUnwrap(bookmark.action), to: bookmark.target)
        XCTAssertEqual(actions, enabled ? [.bookmark] : [])
        XCTAssertFalse(actions.contains(.bookmarks), "The top button must never open the bookmark library")
      }
    }
  }

  func testUnavailableBookmarkKeepsItsPlaceButCannotDispatch() throws {
    let menu = RadiusNativeSidebarPageActions()
    var actions: [RadiusNativeSidebarPageAction] = []
    let content = menu.makeContent(presentation: .init(enabled: true, targetWebContentsId: 1,
      bookmarkActionVisible: false, bookmarkActionEnabled: true), dark: false, onAction: { actions.append($0) })
    let bookmark = try XCTUnwrap(buttons(content.view).first { $0.accessibilityIdentifier() == "radius.page-actions.bookmark-page" })
    XCTAssertFalse(bookmark.isEnabled)
    _ = bookmark.sendAction(try XCTUnwrap(bookmark.action), to: bookmark.target)
    XCTAssertTrue(actions.isEmpty)
  }

  func testPageActionSourceKeepsOpenStateIndependentOfOtherURLPopovers() {
    let button = RadiusNativeURLBarActionButton(kind: .site)
    button.setPageActionsOpen(true)
    XCTAssertEqual(button.accessibilityValue() as? String, "Menu open")
    button.setMenuOpen(false)
    button.update(dark: false, enabled: true, menuOpen: false)
    XCTAssertEqual(button.accessibilityValue() as? String, "Menu open")
    button.setPageActionsOpen(false)
    XCTAssertEqual(button.accessibilityValue() as? String, "Menu closed")
    XCTAssertNil(button.toolTip)
    XCTAssertEqual(RadiusNativeTooltip.content(for: button)?.title, "Site settings")
    XCTAssertEqual(RadiusNativeTooltip.content(for: button)?.shortcut, "⌘E")
    let sidebar = RadiusNativeSidebarActionButton(frame: .zero)
    sidebar.setMenuOpen(true)
    XCTAssertEqual(sidebar.accessibilityValue() as? String, "Menu open")
    sidebar.setMenuOpen(false)
    XCTAssertEqual(sidebar.accessibilityValue() as? String, "Menu closed")
  }
}
