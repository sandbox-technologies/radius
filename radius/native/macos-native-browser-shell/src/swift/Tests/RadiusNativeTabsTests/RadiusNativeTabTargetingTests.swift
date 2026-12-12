import AppKit
import ObjectiveC
import XCTest
@testable import RadiusNativeTabs

@MainActor
private enum TabMenuAnchorRecorder {
  static var source: NSView?
  static var point = CGPoint.zero
}

private extension NSMenu {
  @MainActor
  @objc func radiusRecordTabMenu(positioning item: NSMenuItem?, at point: NSPoint,
                                in view: NSView?) -> Bool {
    TabMenuAnchorRecorder.source = view
    TabMenuAnchorRecorder.point = point
    return false
  }
}

@MainActor
final class RadiusNativeTabTargetingTests: XCTestCase {
  private final class PointerWindow: NSWindow {
    var pointer = NSPoint(x: -100, y: -100)
    override var mouseLocationOutsideOfEventStream: NSPoint { pointer }
  }

  private func state(active: Int = 1, revision: Int = 1, grouped: Bool = true,
    pinnedGroup: Bool = false, pinnedTabs: Bool = false, split: Bool = false,
    collapsed: Bool = false) -> RadiusNativeBrowserShellState {
    .init(revision: revision, nativeRevision: revision, nativeLayoutRevision: revision,
      shellId: "tab-targeting", activeTabId: active, sidebarWidth: 340,
      tabs: (1...60).map { .init(tabId: $0, title: "Tab \($0)", active: $0 == active,
        pinned: pinnedTabs && [29, 30].contains($0)) },
      tabGroups: grouped ? [.init(id: "work", name: "Work", tabIds: Array(1...60),
        collapsed: collapsed, pinned: pinnedGroup)] : [],
      splitLayout: split ? .init(slots: [
        .init(id: "pair", root: .split(id: "pair", axis: .horizontal,
          children: [.leaf(id: "first", tabId: 29), .leaf(id: "second", tabId: 30)],
          sizes: [0.5, 0.5]))
      ], activeSlotId: [29, 30].contains(active) ? "pair" : nil,
        focusedCellId: active == 29 ? "first" : "second") : .init())
  }

  private func withShell(_ state: RadiusNativeBrowserShellState,
    _ body: (RadiusNativeBrowserShellController, PointerWindow, NSView,
      () -> [[String: Any]]) throws -> Void) throws {
    _ = NSApplication.shared
    let window = PointerWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 640),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let canvas = try XCTUnwrap(window.contentView)
    let source = NSView(frame: canvas.bounds)
    canvas.addSubview(source)
    let suite = "RadiusTabTargeting.\(UUID())"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    var intents: [[String: Any]] = []
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { intents.append($0) }, sidebarPreferenceStore: .init(defaults: defaults))
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    canvas.layoutSubtreeIfNeeded()
    try body(controller, window, canvas, { intents })
    XCTAssertFalse(window.isVisible, "Native fixtures must not appear on the user's display")
  }

  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  private func view(_ identifier: String, in canvas: NSView) throws -> NSView {
    try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == identifier })
  }

  private func tab(_ tabId: Int, in canvas: NSView) throws -> NSView {
    // Pinned split members share one collection tile. Unpinned panes each
    // expose their own accessibility identifier and input surface.
    if let tile = descendants(canvas).compactMap({ $0 as? RadiusNativeTabRowView })
      .first(where: { $0.item.isPinnedSplit && $0.item.tabIds.contains(tabId) }) {
      return tile
    }
    return try view("radius.native-shell.tab.\(tabId)", in: canvas)
  }

  private func withRecordedMenu(_ body: () throws -> Void) throws {
    // Exercise the real controller and menu session through their final AppKit
    // call, without displaying a menu or entering its event-tracking loop.
    let original = try XCTUnwrap(class_getInstanceMethod(NSMenu.self,
      #selector(NSMenu.popUp(positioning:at:in:))))
    let replacement = try XCTUnwrap(class_getInstanceMethod(NSMenu.self,
      #selector(NSMenu.radiusRecordTabMenu(positioning:at:in:))))
    method_exchangeImplementations(original, replacement)
    defer {
      method_exchangeImplementations(original, replacement)
      TabMenuAnchorRecorder.source = nil
    }
    try body()
  }

  private func assertMenu(controller: RadiusNativeBrowserShellController, canvas: NSView,
    source: NSView, tabId: Int? = nil, groupId: String? = nil, pointerAnchor: Bool = true) throws {
    let root = try view("radius.native-shell.root", in: canvas)
    let localPoint = CGPoint(x: source.bounds.width * 0.7, y: source.bounds.height * 0.6)
    let click = source.convert(localPoint, to: root)
    var payload: [String: Any] = [
      "presentationTarget": groupId == nil ? "native-shell-tab" : "native-shell-group",
      "items": [["kind": "action", "label": "Close", "action": "close-tab"]],
    ]
    if let tabId { payload["tabId"] = tabId }
    if let groupId { payload["groupId"] = groupId }
    if pointerAnchor { payload["nativeAnchorPoint"] = ["x": click.x, "y": click.y] }
    let request = try JSONDecoder().decode(RadiusNativeContextMenuRequest.self,
      from: JSONSerialization.data(withJSONObject: payload))
    try withRecordedMenu {
      XCTAssertEqual(controller.showContextMenu(request: request), .dismissed)
      let actualSource = try XCTUnwrap(TabMenuAnchorRecorder.source)
      XCTAssertTrue(actualSource === source, "Menu must anchor to the requested row or pane")
      let actualPoint = actualSource.convert(TabMenuAnchorRecorder.point, to: root)
      let expected = pointerAnchor ? click
        : source.convert(.init(x: source.bounds.midX, y: source.bounds.midY), to: root)
      XCTAssertEqual(actualPoint.x, expected.x, accuracy: 0.01)
      XCTAssertEqual(actualPoint.y, expected.y, accuracy: 0.01)
    }
  }

  func testGroupedTabMenusUseTheClickedRowOrSplitPaneInNormalAndPinnedGroups() throws {
    for pinnedGroup in [false, true] {
      for split in [false, true] {
        try withShell(state(active: 30, pinnedGroup: pinnedGroup, split: split)) {
          controller, _, canvas, _ in
          for tabId in [29, 30] {
            let target = try tab(tabId, in: canvas)
            target.scrollToVisible(target.bounds)
            for pointerAnchor in [false, true] {
              try assertMenu(controller: controller, canvas: canvas, source: target,
                tabId: tabId, pointerAnchor: pointerAnchor)
            }
          }
        }
      }
    }
  }

  func testUngroupedAndPinnedTabMenusKeepTheirPointerAndKeyboardAnchors() throws {
    for pinnedTabs in [false, true] {
      for split in [false, true] {
        try withShell(state(active: 30, grouped: false, pinnedTabs: pinnedTabs, split: split)) {
          controller, _, canvas, _ in
          let target = try tab(30, in: canvas)
          target.scrollToVisible(target.bounds)
          for pointerAnchor in [false, true] {
            try assertMenu(controller: controller, canvas: canvas, source: target,
              tabId: 30, pointerAnchor: pointerAnchor)
          }
        }
      }
    }
  }

  func testGroupMenuStillAnchorsToItsHeader() throws {
    try withShell(state()) { controller, _, canvas, _ in
      let header = try view("radius.native-shell.group.work", in: canvas)
      try assertMenu(controller: controller, canvas: canvas, source: header, groupId: "work")
    }
  }

  func testCollapsedGroupExposesTheHeaderMenuWithoutAHiddenTabTarget() throws {
    for pinnedGroup in [false, true] {
      for split in [false, true] {
        try withShell(state(active: 30, pinnedGroup: pinnedGroup, split: split, collapsed: true)) {
          controller, _, canvas, _ in
          let header = try view("radius.native-shell.group.work", in: canvas)
          XCTAssertFalse(descendants(canvas).contains { $0.accessibilityIdentifier() == "radius.native-shell.tab.30" })
          try assertMenu(controller: controller, canvas: canvas, source: header, groupId: "work")
        }
      }
    }
  }

  private func assertSelectedChild(_ target: NSView, in canvas: NSView) throws {
    let document = try view("radius.native-shell.tab-list", in: canvas)
    let selected = try XCTUnwrap(document.accessibilitySelectedChildren() as? [NSView])
    XCTAssertEqual(selected.count, 1)
    XCTAssertTrue(selected.first === target, "Accessibility selection must identify the active tab")
  }

  func testClickingVisibleTabsDoesNotScrollTheSidebarAfterSelectionUpdates() throws {
    for grouped in [false, true] {
      for pinnedGroup in (grouped ? [false, true] : [false]) {
        for split in [false, true] {
          try withShell(state(grouped: grouped, pinnedGroup: pinnedGroup, split: split)) {
            controller, window, canvas, intents in
            let target = try tab(30, in: canvas)
            let scroll = try XCTUnwrap(target.enclosingScrollView)
            let document = try XCTUnwrap(scroll.documentView)
            let targetFrame = target.convert(target.bounds, to: document)
            scroll.contentView.scroll(to: .init(x: 0, y: targetFrame.minY - 80))
            scroll.reflectScrolledClipView(scroll.contentView)
            let before = scroll.contentView.bounds.origin
            XCTAssertTrue(document.visibleRect.contains(targetFrame))
            if grouped {
              let header = try view("radius.native-shell.group.work", in: canvas)
              XCTAssertFalse(document.visibleRect.intersects(header.frame))
            }
            let point = target.convert(.init(x: target.bounds.midX, y: target.bounds.midY), to: nil)
            window.pointer = point
            let down = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: point,
              modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
              eventNumber: 1, clickCount: 1, pressure: 1))
            target.mouseDown(with: down)
            let expectedAction = split ? "focus-split-cell" : "activate-tab"
            if split {
              XCTAssertTrue(intents().isEmpty, "A split press can become a drag and must not change pane focus")
            } else {
              XCTAssertEqual(intents().last?["action"] as? String, expectedAction,
                "Ordinary tabs still activate immediately on press")
            }
            XCTAssertEqual(scroll.contentView.bounds.origin, before)
            let up = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseUp, location: point,
              modifierFlags: [], timestamp: 2, windowNumber: window.windowNumber, context: nil,
              eventNumber: 2, clickCount: 1, pressure: 0))
            target.mouseUp(with: up)
            XCTAssertEqual(intents().last?["action"] as? String, expectedAction)
            XCTAssertEqual(intents().last?["tabId"] as? Int, 30)
            if split { XCTAssertEqual(intents().last?["cellId"] as? String, "second") }
            XCTAssertEqual(intents().filter { $0["action"] as? String == expectedAction }.count, 1)
            XCTAssertEqual(scroll.contentView.bounds.origin, before)
            controller.update(state: state(active: 30, revision: 2, grouped: grouped,
              pinnedGroup: pinnedGroup, split: split), animated: false)
            canvas.layoutSubtreeIfNeeded()
            XCTAssertEqual(target.convert(target.bounds, to: document), targetFrame)
            XCTAssertEqual(scroll.contentView.bounds.origin, before)
            XCTAssertTrue(document.visibleRect.contains(targetFrame))
            try assertSelectedChild(target, in: canvas)
            // A late/repeated release after the native echo cannot replay the click.
            target.mouseUp(with: up)
            XCTAssertEqual(scroll.contentView.bounds.origin, before)
            XCTAssertEqual(intents().filter { $0["action"] as? String == expectedAction }.count, 1)
          }
        }
      }
    }
  }

  func testActivatingAnOffscreenTabStillRevealsTheActualRow() throws {
    for pinnedGroup in [false, true] {
      for split in [false, true] {
        try withShell(state(pinnedGroup: pinnedGroup, split: split)) { controller, _, canvas, _ in
          let target = try tab(30, in: canvas)
          let scroll = try XCTUnwrap(target.enclosingScrollView)
          let document = try XCTUnwrap(scroll.documentView)
          let targetFrame = target.convert(target.bounds, to: document)
          XCTAssertFalse(document.visibleRect.intersects(targetFrame))
          let before = scroll.contentView.bounds.origin
          controller.update(state: state(active: 30, revision: 2,
            pinnedGroup: pinnedGroup, split: split), animated: false)
          canvas.layoutSubtreeIfNeeded()
          XCTAssertNotEqual(scroll.contentView.bounds.origin, before)
          XCTAssertTrue(document.visibleRect.contains(targetFrame))
          try assertSelectedChild(target, in: canvas)
        }
      }
    }
  }
}
