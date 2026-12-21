import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeBookmarkSidebarAnchorTests: XCTestCase {
  func testSingleAndSplitBookmarkEditorsUseThePersistentSidebarAnchor() throws {
    _ = NSApplication.shared
    for split in [false, true] {
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1_200, height: 700),
        styleMask: [.borderless], backing: .buffered, defer: false)
      let source = NSView(frame: window.contentView?.bounds ?? .zero)
      window.contentView?.addSubview(source)
      let cell = split ? "left" : nil
      let layout = RadiusNativeTabLayout(slots: [.init(id: "slot", root: split
        ? .split(id: "split", axis: .horizontal,
          children: [.leaf(id: "left", tabId: 11), .leaf(id: "right", tabId: 12)], sizes: [0.5, 0.5])
        : .leaf(id: "single", tabId: 11))], activeSlotId: "slot", focusedCellId: split ? "left" : "single")
      let state = RadiusNativeBrowserShellState(shellId: "bookmark-anchor", activeTabId: 11,
        singlePaneLayout: .init(enabled: !split, targetWebContentsId: split ? nil : 11,
          bookmarkActionVisible: true, bookmarkActionEnabled: true, siteMenuVisible: true),
        splitPaneToolbars: split ? [
          .init(cellId: "left", tabId: 11, addressBarPresentation: .init(tabId: 11, url: "https://example.test"),
            bookmarkActionVisible: true, bookmarkActionEnabled: true, siteMenuVisible: true),
          .init(cellId: "right", tabId: 12, addressBarPresentation: .init(tabId: 12, url: "https://other.test")),
        ] : [],
        tabs: [.init(tabId: 11, title: "Example", url: "https://example.test/", active: true), .init(tabId: 12, title: "Other", url: "https://other.test/")],
        splitLayout: layout)
      let controller = RadiusNativeBrowserShellController(sourceView: source, state: state, intentHandler: { _ in })
      XCTAssertTrue(controller.attach())
      defer { controller.detach() }
      window.contentView?.layoutSubtreeIfNeeded()
      XCTAssertTrue(controller.debugBookmarkControlIsHidden, "Old page toolbar bookmark icon is intentionally absent")
      XCTAssertFalse(controller.debugSiteControlIsHidden)
      func request(tabId: Int, cellId: String?) throws -> RadiusNativeBookmarkPopoverRequest {
        try JSONDecoder().decode(RadiusNativeBookmarkPopoverRequest.self, from: JSONSerialization.data(withJSONObject: [
          "sourceTabId": tabId, "sourceCellId": cellId as Any? ?? NSNull(),
          "title": "Bookmark added", "name": "Example", "folders": [], "currentFolderId": "1",
        ]))
      }
      XCTAssertFalse(controller.showBookmarkPopover(promptId: "stale-tab",
        request: try request(tabId: 12, cellId: cell), resolveHandler: { _ in }))
      XCTAssertFalse(controller.showBookmarkPopover(promptId: "stale-cell",
        request: try request(tabId: 11, cellId: "replaced-cell"), resolveHandler: { _ in }))
      XCTAssertTrue(controller.showBookmarkPopover(promptId: "current",
        request: try request(tabId: 11, cellId: cell), resolveHandler: { _ in }))
      // Tear down before AppKit's deferred presentation. This proves anchor
      // ownership without displaying a window or using browser data.
      controller.detach()
      XCTAssertFalse(controller.showBookmarkPopover(promptId: "detached",
        request: try request(tabId: 11, cellId: cell), resolveHandler: { _ in }))
      XCTAssertFalse(window.isVisible)
    }
  }
}
