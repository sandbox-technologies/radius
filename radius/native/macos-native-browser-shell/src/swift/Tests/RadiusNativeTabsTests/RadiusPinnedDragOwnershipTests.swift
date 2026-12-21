import AppKit
import XCTest
@testable import RadiusNativeTabs

/// Exercise the real AppKit controller without showing a window or posting input.
final class RadiusPinnedDragOwnershipTests: XCTestCase {
  private func descendants<T: NSView>(_ type: T.Type, in view: NSView) -> [T] {
    view.subviews.flatMap { (($0 as? T).map { [$0] } ?? []) + descendants(type, in: $0) }
  }

  private func event(_ type: NSEvent.EventType, _ point: CGPoint) -> NSEvent {
    NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: 0,
      windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
  }

  @MainActor
  func testNormalToPinnedRetainsMouseDownViewAndCommitsOnce() throws {
    for initiallyPinned in [false, true] {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    let host = NSView(frame: window.contentView!.bounds)
    window.contentView!.addSubview(host)
    var intents: [[String: Any]] = []
    let state = RadiusNativeBrowserShellState(shellId: "pin-drag-owner", activeTabId: 3, tabs: [
      .init(tabId: 1, title: "Pinned", pinned: initiallyPinned),
      .init(tabId: 2, title: "Normal"), .init(tabId: 3, title: "Dragged", active: true),
    ])
    let controller = RadiusNativeBrowserShellController(sourceView: host, state: state,
      intentHandler: { intents.append($0) })
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    window.contentView!.layoutSubtreeIfNeeded()
    let rows = descendants(RadiusNativeTabRowView.self, in: window.contentView!)
    let source = try XCTUnwrap(rows.first { $0.item.tabIds == [3] })
    let pinned = try XCTUnwrap(rows.first { $0.item.tabIds == [1] })
    let parent = source.superview
    let sourceFrame = source.frame
    let sourceItem = source.item
    let press = source.convert(CGPoint(x: 20, y: 17), to: nil)
    let destination = initiallyPinned
      ? pinned.convert(CGPoint(x: pinned.bounds.maxX - 10, y: pinned.bounds.midY), to: nil)
      : CGPoint(x: 180, y: window.contentView!.bounds.height - RadiusSidebarSceneBuilder.build(state: state).projectsHeaderTop + 8)
    source.mouseDown(with: event(.leftMouseDown, press))
    source.mouseDragged(with: event(.leftMouseDragged, destination))
    XCTAssertEqual(controller.debugDragPlacement, .pinnedTab(index: initiallyPinned ? 1 : 0))
    XCTAssertTrue(source.superview === parent, "Preview must not reparent the AppKit mouse-down receiver")
    XCTAssertEqual(source.frame, sourceFrame, "Only the ghost and siblings move during drag")
    XCTAssertEqual(source.item, sourceItem, "Mouse-down receiver keeps its original shape and callbacks")
    controller.update(state: state, animated: false)
    XCTAssertTrue(source.superview === parent, "A concurrent native snapshot must not replace the receiver")
    for dx in [-8.0, -16, -24] {
      source.mouseDragged(with: event(.leftMouseDragged, destination.applying(CGAffineTransform(translationX: dx, y: 0))))
      XCTAssertNotNil(controller.debugDragPlacement)
    }
    let ghost = try XCTUnwrap(descendants(RadiusNativeTabRowView.self, in: window.contentView!)
      .first { $0.item.id.hasPrefix("drag-ghost:") })
    XCTAssertEqual(ghost.convert(CGPoint(x: ghost.bounds.midX, y: ghost.bounds.midY), to: nil),
      CGPoint(x: destination.x - 24, y: destination.y))
    source.mouseUp(with: event(.leftMouseUp, destination))
    let commits = intents.filter { $0["action"] as? String == "reorder-tab" }
    XCTAssertEqual(commits.count, 1)
    XCTAssertEqual(commits.first?["targetPinned"] as? Bool, true)
    XCTAssertEqual(commits.first?["tabIds"] as? [Int], [3])
    XCTAssertNil(source.superview, "Release disposes the retained mouse receiver")
    XCTAssertFalse(window.isVisible)
    }
  }

  @MainActor
  func testScrolledGroupBehindPinnedTileCannotCaptureDrop() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    let host = try XCTUnwrap(window.contentView)
    var intents: [[String: Any]] = []
    let state = RadiusNativeBrowserShellState(shellId: "scrolled-pin-drop", activeTabId: 5,
      tabs: (1...40).map { .init(tabId: $0, title: "Tab \($0)", active: $0 == 5, pinned: $0 == 1) },
      tabGroups: [.init(id: "group", name: "Group", tabIds: [2, 3, 4])])
    let controller = RadiusNativeBrowserShellController(sourceView: host, state: state,
      intentHandler: { intents.append($0) })
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    host.layoutSubtreeIfNeeded()
    let rows = descendants(RadiusNativeTabRowView.self, in: host)
    let source = try XCTUnwrap(rows.first { $0.item.tabIds == [5] })
    let pinned = try XCTUnwrap(rows.first { $0.item.tabIds == [1] })
    let clipped = try XCTUnwrap(rows.first { $0.item.tabIds == [2] })
    let scroll = try XCTUnwrap(source.enclosingScrollView)

    let destination = pinned.convert(CGPoint(x: pinned.bounds.maxX - 10, y: pinned.bounds.midY), to: nil)
    let clippedCenter = CGPoint(x: 20, y: clipped.bounds.midY)
    let offset = destination.y - clipped.convert(clippedCenter, to: nil).y
    XCTAssertGreaterThan(offset, 0)
    scroll.contentView.scroll(to: CGPoint(x: 0, y: offset))
    scroll.reflectScrolledClipView(scroll.contentView)
    XCTAssertEqual(clipped.convert(clippedCenter, to: nil).y, destination.y, accuracy: 1)
    XCTAssertFalse(clipped.visibleRect.contains(clippedCenter))
    let pressInSource = CGPoint(x: 20, y: source.bounds.midY)
    XCTAssertTrue(source.visibleRect.contains(pressInSource))
    let press = source.convert(pressInSource, to: nil)

    source.mouseDown(with: event(.leftMouseDown, press))
    source.mouseDragged(with: event(.leftMouseDragged, destination))
    XCTAssertEqual(controller.debugDragPlacement, .pinnedTab(index: 1))
    source.mouseUp(with: event(.leftMouseUp, destination))
    let commits = intents.filter { $0["action"] as? String == "reorder-tab" }
    XCTAssertEqual(commits.count, 1)
    XCTAssertEqual(commits.first?["targetPinned"] as? Bool, true)
    XCTAssertEqual(commits.first?["targetPinnedIndex"] as? Int, 1)
  }

  @MainActor
  func testSplitKeepsItsEventViewAndMovesAsOnePinnedTile() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    let host = NSView(frame: window.contentView!.bounds)
    window.contentView!.addSubview(host)
    var intents: [[String: Any]] = []
    let state = RadiusNativeBrowserShellState(shellId: "split-pin-owner", activeTabId: 2, tabs: [
      .init(tabId: 1, title: "Pinned", pinned: true),
      .init(tabId: 2, title: "Dragged", active: true), .init(tabId: 3, title: "Residual"),
    ], splitLayout: .init(slots: [.init(id: "split-row", root: .split(id: "split", axis: .horizontal,
      children: [.leaf(id: "two", tabId: 2), .leaf(id: "three", tabId: 3)], sizes: [0.5, 0.5]))]))
    let controller = RadiusNativeBrowserShellController(sourceView: host, state: state,
      intentHandler: { intents.append($0) })
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    window.contentView!.layoutSubtreeIfNeeded()
    let rows = descendants(RadiusNativeTabRowView.self, in: window.contentView!)
    let source = try XCTUnwrap(rows.first { $0.item.tabIds == [2, 3] })
    let segment = try XCTUnwrap(source.contextMenuSourceView(forTabId: 2))
    let segmentParent = segment.superview
    let pinned = try XCTUnwrap(rows.first { $0.item.tabIds == [1] })
    let press = segment.convert(CGPoint(x: 20, y: 17), to: nil)
    let destination = pinned.convert(CGPoint(x: pinned.bounds.maxX - 10, y: pinned.bounds.midY), to: nil)
    segment.mouseDown(with: event(.leftMouseDown, press))
    segment.mouseDragged(with: event(.leftMouseDragged, destination))
    XCTAssertTrue(segment.superview === segmentParent)
    XCTAssertTrue(segment.window === window)
    XCTAssertEqual(controller.debugDragPlacement, .pinnedTab(index: 1))
    let residualRows = descendants(RadiusNativeTabRowView.self, in: window.contentView!)
      .filter { $0.item.tabIds == [3] }
    XCTAssertEqual(residualRows.count, 0)
    XCTAssertEqual(controller.debugDragGhostItem?.tabIds, [2, 3])
    segment.mouseDragged(with: event(.leftMouseDragged, CGPoint(x: destination.x - 20, y: destination.y)))
    XCTAssertNotNil(controller.debugDragPlacement)
    segment.mouseUp(with: event(.leftMouseUp, destination))
    XCTAssertEqual(intents.filter { $0["action"] as? String == "reorder-tab" }.count, 1)
    XCTAssertEqual(intents.last(where: { $0["action"] as? String == "reorder-tab" })?["tabIds"] as? [Int], [2, 3])
    XCTAssertNil(source.superview)
  }

  @MainActor
  func testPinnedTabCanStartAnEmptyRegularList() throws {
    _ = NSApplication.shared
    for count in [1, 3] {
      let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
        styleMask: [.borderless], backing: .buffered, defer: false)
      let host = NSView(frame: window.contentView!.bounds)
      window.contentView!.addSubview(host)
      var intents: [[String: Any]] = []
      let state = RadiusNativeBrowserShellState(shellId: "unpin-first", activeTabId: 1,
        tabs: (1...count).map { .init(tabId: $0, title: "Pinned", active: $0 == 1, pinned: true) })
      let controller = RadiusNativeBrowserShellController(sourceView: host, state: state,
        intentHandler: { intents.append($0) })
      controller.debugSetReducedMotion(true)
      XCTAssertTrue(controller.attach())
      defer { controller.detach() }
      window.contentView!.layoutSubtreeIfNeeded()
      let source = try XCTUnwrap(descendants(RadiusNativeTabRowView.self, in: window.contentView!)
        .first { $0.item.tabIds == [1] })
      let press = source.convert(CGPoint(x: 20, y: 17), to: nil)
      let destination = CGPoint(x: press.x, y: press.y - 130)
      source.mouseDown(with: event(.leftMouseDown, press))
      source.mouseDragged(with: event(.leftMouseDragged, destination))
      XCTAssertEqual(controller.debugDragPlacement, .normal(orderIndex: count - 1))
      source.mouseUp(with: event(.leftMouseUp, destination))
      let moves = intents.filter { $0["action"] as? String == "reorder-tab" }
      XCTAssertEqual(moves.count, 1)
      XCTAssertEqual(moves.first?["targetPinned"] as? Bool, false)
      XCTAssertEqual(moves.first?["index"] as? Int, count - 1)
    }
  }

  @MainActor
  func testPinnedToNormalKeepsReceivingMovementAndCancellationRestoresCommittedRows() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    let host = NSView(frame: window.contentView!.bounds)
    window.contentView!.addSubview(host)
    var intents: [[String: Any]] = []
    let state = RadiusNativeBrowserShellState(shellId: "unpin-cancel", activeTabId: 1, tabs: [
      .init(tabId: 1, title: "Pinned", active: true, pinned: true),
      .init(tabId: 2, title: "Normal"), .init(tabId: 3, title: "Other"),
    ])
    let controller = RadiusNativeBrowserShellController(sourceView: host, state: state,
      intentHandler: { intents.append($0) })
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    window.contentView!.layoutSubtreeIfNeeded()
    let rows = descendants(RadiusNativeTabRowView.self, in: window.contentView!)
    let source = try XCTUnwrap(rows.first { $0.item.tabIds == [1] })
    let target = try XCTUnwrap(rows.first { $0.item.tabIds == [3] })
    let parent = source.superview
    let press = source.convert(CGPoint(x: 20, y: 17), to: nil)
    let destination = target.convert(CGPoint(x: 20, y: target.bounds.maxY - 1), to: nil)
    source.mouseDown(with: event(.leftMouseDown, press))
    source.mouseDragged(with: event(.leftMouseDragged, destination))
    XCTAssertEqual(controller.debugDragPlacement, .normal(orderIndex: 2))
    XCTAssertTrue(source.superview === parent)
    for offset in [0.0, 1, 0, -1, 0] {
      source.mouseDragged(with: event(.leftMouseDragged, CGPoint(x: destination.x, y: destination.y + offset)))
      XCTAssertEqual(controller.debugDragPlacement, .normal(orderIndex: 2))
    }
    let escape = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero,
      modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
      characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
    source.keyDown(with: escape)
    source.mouseUp(with: event(.leftMouseUp, destination))
    XCTAssertNil(controller.debugDragPlacement)
    XCTAssertNil(source.superview)
    let restored = descendants(RadiusNativeTabRowView.self, in: window.contentView!)
      .filter { !$0.item.id.hasPrefix("drag-ghost:") }
    XCTAssertEqual(restored.filter { $0.item.tabIds == [1] }.count, 1)
    XCTAssertEqual(restored.first { $0.item.tabIds == [1] }?.item.kind, .pinnedTab)
    XCTAssertTrue(intents.filter { $0["action"] as? String == "reorder-tab" }.isEmpty)
  }

  @MainActor
  func testRowUsesWindowCoordinatesIfActivationMovesItsFrame() throws {
    let row = RadiusNativeTabRowView(item: .init(id: "source", kind: .tab, tabIds: [1],
      groupId: nil, title: "Source", active: false, pinned: false, collapsed: false,
      frame: CGRect(x: 8, y: 300, width: 240, height: 34)))
    let parent = NSView(frame: CGRect(x: 0, y: 0, width: 400, height: 700))
    parent.addSubview(row)
    row.frame = row.item.frame
    let press = row.convert(CGPoint(x: 20, y: 17), to: nil)
    var beginnings: [CGPoint] = []
    row.onActivate = { _ in row.frame.origin.y += 80 }
    row.onBeginDrag = { _, origin in beginnings.append(origin); row.frame.origin.y += 30 }
    var updates: [CGPoint] = []
    row.onDrag = { _, point in updates.append(point) }
    row.mouseDown(with: event(.leftMouseDown, press))
    let moved = CGPoint(x: press.x, y: press.y - 20)
    row.mouseDragged(with: event(.leftMouseDragged, moved))
    XCTAssertEqual(beginnings, [press])
    XCTAssertEqual(updates, [moved], "Begin callback moving a row must not offset the same event's pointer")
  }
}
