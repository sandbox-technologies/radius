import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeTabHoverAnchorTests: XCTestCase {
  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  private func withShell(width: Double = 340, axis: RadiusNativeSplitAxis = .horizontal,
    grouped: Bool = false,
    _ body: (RadiusNativeBrowserShellController, NSWindow, RadiusNativeTabRowView,
      RadiusNativeTabRowView, () -> [[String: Any]]) throws -> Void
  ) throws {
    _ = NSApplication.shared
    let window = RadiusNativeHoverTestWindow(contentRect: .init(x: -12000, y: -12000, width: 1100, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let canvas = try XCTUnwrap(window.contentView)
    let source = NSView(frame: canvas.bounds)
    canvas.addSubview(source)
    let suite = "TabHoverAnchor.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    let state = RadiusNativeBrowserShellState(shellId: suite, activeTabId: 1,
      sidebarWidth: width, tabs: (1...40).map {
        .init(tabId: $0, title: "Owned tab \($0)", active: $0 == 1)
      }, tabGroups: grouped ? [.init(id: "group", name: "Owned group", tabIds: [1, 2, 3], collapsed: false)] : [],
      splitLayout: .init(slots: [.init(id: "split", root: .split(id: "outer", axis: axis,
        children: [.leaf(id: "one", tabId: 1), .split(id: "inner", axis: .vertical,
          children: [.leaf(id: "two", tabId: 2), .leaf(id: "three", tabId: 3)], sizes: [0.4, 0.6])],
        sizes: [0.3, 0.7]))] + (4...40).map {
          .init(id: "slot-\($0)", root: .leaf(id: "cell-\($0)", tabId: $0))
        }, activeSlotId: "split", focusedCellId: "one"))
    var intents: [[String: Any]] = []
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { intents.append($0) }, sidebarPreferenceStore: .init(defaults: defaults), applicationIsActive: { true })
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    canvas.layoutSubtreeIfNeeded()
    window.orderFront(nil)
    defer {
      controller.detach(); window.close(); defaults.removePersistentDomain(forName: suite)
    }
    let rows = descendants(canvas).compactMap { $0 as? RadiusNativeTabRowView }
    let split = try XCTUnwrap(rows.first { $0.item.kind == .tab && $0.item.tabIds == [1, 2, 3] })
    let single = try XCTUnwrap(rows.first { $0.item.kind == .tab && $0.item.tabIds == [4] })
    try body(controller, window, split, single, { intents })
    XCTAssertTrue(NSScreen.screens.allSatisfy { !$0.frame.intersects(window.frame) })
  }

  private func rect(_ value: Any?) throws -> CGRect {
    let object = try XCTUnwrap(value as? [String: Any])
    return try .init(x: XCTUnwrap(object["x"] as? CGFloat), y: XCTUnwrap(object["y"] as? CGFloat),
      width: XCTUnwrap(object["width"] as? CGFloat), height: XCTUnwrap(object["height"] as? CGFloat))
  }

  func testEverySplitPaneUsesTheWholeSlotForBothHoverRoutes() throws {
    for width in [260.0, 340, 480] {
      for axis: RadiusNativeSplitAxis in [.horizontal, .vertical] {
        for grouped in [false, true] {
          try withShell(width: width, axis: axis, grouped: grouped) { controller, _, row, single, intents in
            let expected = try XCTUnwrap(controller.debugRowFrameInRoot(for: row.item.id))
            for segment in row.item.segments {
              let leaf = try XCTUnwrap(row.contextMenuSourceView(forTabId: segment.tabId))
              XCTAssertLessThan(leaf.bounds.width, row.bounds.width,
                "Pane-specific context menu and drag hit targets must stay separate")
              row.onHoverSplitSegment?(segment, leaf, true)
              let intent = try XCTUnwrap(intents().last)
              XCTAssertEqual(intent["action"] as? String, "hover-tab")
              XCTAssertEqual(intent["tabId"] as? Int, segment.tabId)
              XCTAssertEqual(try rect(intent["anchorRect"]), expected, "Renderer-owned hover anchor")
              XCTAssertEqual(controller.nativeHoverAnchor(for: Int32(segment.tabId)), expected,
                "Native-owned hover anchor")
              row.onHoverSplitSegment?(segment, leaf, false)
              XCTAssertEqual(intents().last?["action"] as? String, "leave-tab")
              XCTAssertEqual(intents().last?["tabId"] as? Int, segment.tabId)
            }
            single.onHover?(single.item, single, true)
            let singleRect = try XCTUnwrap(controller.debugRowFrameInRoot(for: single.item.id))
            XCTAssertEqual(try rect(intents().last?["anchorRect"]), singleRect)
            XCTAssertEqual(controller.nativeHoverAnchor(for: 4), singleRect)
            if !grouped {
              XCTAssertEqual(expected.maxX, singleRect.maxX, accuracy: 0.001,
                "Split and ordinary cards must align at the same right edge")
            }
          }
        }
      }
    }
  }

  func testAnchorTracksLiveRowGeometryAndRejectsHiddenOrDetachedRows() throws {
    try withShell { controller, window, row, _, intents in
      let original = try XCTUnwrap(controller.debugRowFrameInRoot(for: row.item.id))
      row.frame.size.width += 40
      row.layoutSubtreeIfNeeded()
      let scroll = try XCTUnwrap(row.enclosingScrollView)
      scroll.contentView.scroll(to: .init(x: 0, y: 4))
      scroll.reflectScrolledClipView(scroll.contentView)
      let expected = try XCTUnwrap(controller.debugRowFrameInRoot(for: row.item.id))
      XCTAssertEqual(expected.width, original.width + 40)
      XCTAssertEqual(expected.minY, original.minY - 4)
      for segment in row.item.segments {
        row.onHoverSplitSegment?(segment, try XCTUnwrap(row.contextMenuSourceView(forTabId: segment.tabId)), true)
        XCTAssertEqual(try rect(intents().last?["anchorRect"]), expected)
        XCTAssertEqual(controller.nativeHoverAnchor(for: Int32(segment.tabId)), expected)
      }
      XCTAssertTrue(window.makeFirstResponder(row))
      row.isHidden = true
      XCTAssertNil(controller.nativeHoverAnchor(for: 1))
      row.isHidden = false
      scroll.contentView.scroll(to: .init(x: 0, y: 900))
      scroll.reflectScrolledClipView(scroll.contentView)
      XCTAssertNil(controller.nativeHoverAnchor(for: 1))
      controller.detach()
      XCTAssertNil(controller.nativeHoverAnchor(for: 1))
      XCTAssertNil(controller.nativeHoverAnchor(for: 999))
    }
  }

  func testTabHoverSourcesDoNotAlsoInstallPlainTextTooltips() throws {
    try withShell { _, _, split, single, _ in
      let panes = try split.item.segments.map {
        try XCTUnwrap(split.contextMenuSourceView(forTabId: $0.tabId))
      }
      let sources: [NSView] = [split, single] + panes
      // Also remove an entry left by an earlier realization of the row.
      for source in sources {
        RadiusNativeTooltip.install(on: source, title: "Stale tab tooltip")
      }
      for _ in 0..<2 {
        RadiusNativeSidebarTooltips.update(in: split)
        RadiusNativeSidebarTooltips.update(in: single)
        for source in sources {
          XCTAssertNil(RadiusNativeTooltip.content(for: source))
          XCTAssertNil(source.toolTip)
          XCTAssertFalse((source.accessibilityLabel() ?? "").isEmpty,
            "Removing duplicate hover text must preserve the accessible tab title")
        }
        single.reconcilePointerHover(at: single.convert(.init(x: 40, y: single.bounds.midY), to: nil))
        XCTAssertTrue(descendants(single).contains {
          RadiusNativeTooltip.content(for: $0)?.title == "Close Tab"
        }, "Child action controls retain their own tooltips")
      }
    }
  }

  func testSingleChatTabDoesNotRegisterATextTooltipAnywhereInTheSidebar() throws {
    _ = NSApplication.shared
    let window = RadiusNativeHoverTestWindow(
      contentRect: .init(x: -12000, y: -12000, width: 1100, height: 840),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let canvas = try XCTUnwrap(window.contentView)
    let source = NSView(frame: canvas.bounds)
    canvas.addSubview(source)
    let suite = "SingleChatTooltip.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    let state = RadiusNativeBrowserShellState(shellId: suite, activeTabId: 1,
      sidebarWidth: 330, tabs: [.init(tabId: 1, title: "New Chat", active: true)])
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { _ in }, sidebarPreferenceStore: .init(defaults: defaults),
      applicationIsActive: { true })
    controller.debugSetReducedMotion(true)
    defer {
      controller.detach(); window.close(); defaults.removePersistentDomain(forName: suite)
    }
    XCTAssertTrue(controller.attach())
    canvas.layoutSubtreeIfNeeded()
    window.orderFront(nil)
    let views = descendants(canvas)
    let row = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeTabRowView }
      .first { $0.item.tabIds == [1] })
    XCTAssertEqual(row.accessibilityLabel(), "New Chat")
    for view in views {
      XCTAssertNotEqual(RadiusNativeTooltip.content(for: view)?.title, "New Chat",
        "No child or full-height ancestor may register the tab title as a footer tooltip")
      XCTAssertNotEqual(view.toolTip, "New Chat")
    }
    XCTAssertNotNil(controller.nativeHoverAnchor(for: 1),
      "The interactive hover card still has its tab-row anchor")
  }
}
