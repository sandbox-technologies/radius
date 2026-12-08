import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeTabHoverActivationTests: XCTestCase {
  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  func testMouseDownDismissesPreviewBeforeDispatchForActivePinnedAndSplitTabs() throws {
    _ = NSApplication.shared
    let window = RadiusNativeHoverTestWindow(contentRect: .init(x: -12000, y: -12000, width: 1100, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let canvas = try XCTUnwrap(window.contentView)
    let source = NSView(frame: canvas.bounds)
    canvas.addSubview(source)
    let suite = "HoverActivation.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    let state = RadiusNativeBrowserShellState(shellId: suite, activeTabId: 2, sidebarWidth: 340,
      tabs: (1...4).map { .init(tabId: $0, title: "Tab \($0)", active: $0 == 2, pinned: $0 == 1) },
      splitLayout: .init(slots: [
        .init(id: "pinned", root: .leaf(id: "cell-1", tabId: 1)),
        .init(id: "active", root: .leaf(id: "cell-2", tabId: 2)),
        .init(id: "split", root: .split(id: "root", axis: .horizontal,
          children: [3, 4].map { .leaf(id: "cell-\($0)", tabId: $0) }, sizes: nil)),
      ], activeSlotId: "active", focusedCellId: "cell-2"))
    var panel: NSWindow?
    var activations: [Int] = []
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { intent in
        guard let action = intent["action"] as? String,
          action == "activate-tab" || action == "focus-split-cell" else { return }
        XCTAssertNotNil(panel)
        XCTAssertFalse(panel?.isVisible ?? true, "Dismiss before the renderer receives activation")
        XCTAssertNil(panel?.parent)
        if let tabId = intent["tabId"] as? Int { activations.append(tabId) }
      }, sidebarPreferenceStore: .init(defaults: defaults), applicationIsActive: { true })
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer { controller.detach(); window.close(); defaults.removePersistentDomain(forName: suite) }
    canvas.layoutSubtreeIfNeeded()
    let rows = descendants(canvas).compactMap { $0 as? RadiusNativeTabRowView }
    var invalidations = 0
    controller.onNativeHoverInvalidated = { invalidations += 1 }

    for (index, tabId) in [2, 1, 3, 4].enumerated() {
      let row = try XCTUnwrap(rows.first { $0.item.tabIds.contains(tabId) })
      let target = try XCTUnwrap(row.contextMenuSourceView(forTabId: tabId))
      let request = RadiusNativeTabHoverCardRequest(
        anchorRect: .init(x: 8, y: 100, width: 330, height: 34), coordinateSpace: "view",
        title: "Tab \(tabId)", url: "https://example.test", host: "example.test",
        faviconDataUri: nil, items: [], pinned: tabId == 1,
        showBookmarkAction: true, bookmarkFilled: false, placement: "right")
      let promptId = "hover-\(tabId)"
      XCTAssertTrue(controller.showTabHoverCard(promptId: promptId, request: request, eventHandler: { _ in }))
      panel = try XCTUnwrap(window.childWindows?.first)
      XCTAssertTrue(panel?.isVisible == true)
      let point = target.convert(.init(x: target.bounds.midX, y: target.bounds.midY), to: nil)
      let down = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: point,
        modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
        eventNumber: 1, clickCount: 1, pressure: 1))
      let invalidationsBefore = invalidations
      target.mouseDown(with: down)
      if tabId >= 3 {
        XCTAssertEqual(activations.count, index, "Split press dismisses preview without changing pane focus")
        XCTAssertGreaterThan(invalidations, invalidationsBefore, "Cancel scheduled native hover work as well as the current panel")
      } else {
        XCTAssertEqual(activations.last, tabId, "Ordinary tabs still activate immediately")
      }
      XCTAssertFalse(panel?.isVisible ?? true, "Preview must dismiss at press, even before split click release")
      XCTAssertNil(panel?.parent)
      XCTAssertFalse(controller.hideTabHoverCard(promptId: promptId), "No stale session remains")
      let up = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseUp, location: point,
        modifierFlags: [], timestamp: 2, windowNumber: window.windowNumber, context: nil,
        eventNumber: 2, clickCount: 1, pressure: 0))
      target.mouseUp(with: up)
      XCTAssertEqual(activations.last, tabId)
      XCTAssertEqual(activations.count, index + 1)
      if tabId >= 3 {
        let cancelledPrompt = "cancelled-\(tabId)"
        XCTAssertTrue(controller.showTabHoverCard(promptId: cancelledPrompt, request: request, eventHandler: { _ in }))
        panel = try XCTUnwrap(window.childWindows?.first)
        target.mouseDown(with: down)
        XCTAssertFalse(panel?.isVisible ?? true)
        XCTAssertNil(panel?.parent)
        row.cancelActiveDrag()
        target.mouseUp(with: up)
        XCTAssertEqual(activations.count, index + 1, "Cancelled split presses never activate on a late release")
        XCTAssertFalse(controller.hideTabHoverCard(promptId: cancelledPrompt))
      }
    }
    XCTAssertTrue(NSScreen.screens.allSatisfy { !$0.frame.intersects(window.frame) })
  }
}
