import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusCollapsedGroupSelectionTests: XCTestCase {
  private func state(active: Int? = 2, collapsed: Bool = true, split: Bool = false,
                     project: Bool = false) -> RadiusNativeBrowserShellState {
    .init(shellId: "collapsed-selection", activeTabId: active, sidebarWidth: 290,
      tabs: (1...4).map { .init(tabId: $0, title: "Tab \($0)", active: $0 == active) },
      tabGroups: [.init(id: "g", name: "Research", tabIds: [1, 2, 3], collapsed: collapsed,
        pinned: project, kind: project ? "project-chat" : nil, projectId: project ? "project" : nil)],
      splitLayout: split ? .init(slots: [.init(id: "pair", root: .split(id: "split", axis: .horizontal,
        children: [.leaf(id: "a", tabId: 1), .leaf(id: "b", tabId: 2)], sizes: [0.3, 0.7]))],
        activeSlotId: "pair", focusedCellId: active == 1 ? "a" : "b") : .init())
  }

  private func scene(_ state: RadiusNativeBrowserShellState) -> RadiusSidebarScene {
    RadiusSidebarSceneBuilder.build(state: state, style: .sidebarBrowser)
  }

  func testCollapsedFolderHidesEvenTheActiveRow() {
    for project in [false, true] {
      let result = scene(state(project: project))
      XCTAssertTrue(result.rows.filter { $0.groupId == "g" && $0.kind == .tab }.isEmpty)
      XCTAssertTrue(result.rows.first { $0.kind == .groupHeader }?.collapsed == true)
    }
  }

  func testSelectionChangesKeepRowsHiddenWithoutExpandingTheGroup() {
    var cache = RadiusSidebarSceneCache()
    for active in [1, 3, 2] {
      let result = cache.build(state: state(active: active), style: .sidebarBrowser)
      XCTAssertEqual(result.rows.filter { $0.kind == .tab && $0.groupId == "g" }.map(\.tabIds), [])
      XCTAssertTrue(result.rows.first { $0.kind == .groupHeader }?.collapsed == true)
    }
    XCTAssertEqual(cache.debugBuildCount, 3)
  }

  func testInactiveAndMissingSelectionsFullyCollapseTheGroup() {
    for active: Int? in [4, nil, 99] {
      XCTAssertTrue(scene(state(active: active)).rows.filter { $0.groupId == "g" && $0.kind == .tab }.isEmpty)
    }
  }

  func testSelectedSplitRemainsOneIntactRowWithTheCorrectActivePane() throws {
    XCTAssertFalse(scene(state(split: true)).rows.contains { $0.kind == .tab && $0.groupId == "g" })
    let result = scene(state(collapsed: false, split: true))
    let children = result.rows.filter { $0.groupId == "g" && $0.kind == .tab }
    XCTAssertEqual(children.map(\.tabIds), [[1, 2], [3]])
    let row = try XCTUnwrap(children.first)
    XCTAssertEqual(row.id, "slot:pair")
    XCTAssertEqual(row.segments.filter(\.active).map(\.tabId), [2])
  }

  func testExpansionRestoresOriginalOrderAndRowIdentity() {
    let expanded = scene(state(collapsed: false))
    let collapsed = scene(state())
    XCTAssertEqual(expanded.rows.filter { $0.kind == .tab && $0.groupId == "g" }.map(\.tabIds), [[1], [2], [3]])
    XCTAssertFalse(collapsed.rows.contains { $0.kind == .tab && $0.active })
    XCTAssertEqual(expanded.rows.first { $0.kind == .tab && $0.active }?.id, "slot:tab:2")
  }

  func testEmptyFolderImmediatelyFollowsCollapsedHeader() {
    let input = RadiusNativeBrowserShellState(shellId: "empty-folder-order", activeTabId: 2,
      tabs: (1...4).map { .init(tabId: $0, title: "Tab \($0)", active: $0 == 2) },
      tabGroups: [.init(id: "g", name: "Research", tabIds: [1, 2, 3], collapsed: true),
        .init(id: "empty", name: "Folder", tabIds: [], kind: "project-chat", emptyGroupOrderIndex: 3)])
    let rows = scene(input).rows
    XCTAssertEqual(rows.map(\.id), ["group:g",
      "group:empty", "group-empty:empty", "group-spacer:empty", "slot:tab:4"])
  }

  func testCollapseHidesSelectionButRetainsFocusAcrossInterruptedDrawerMotion() throws {
    for reduced in [false, true] {
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 650),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let canvas = NSView(frame: .init(x: 0, y: 0, width: 900, height: 650))
      window.contentView = canvas
      let source = NSView(frame: canvas.bounds); canvas.addSubview(source)
      let input = NSTextField(frame: .init(x: 450, y: 300, width: 200, height: 30))
      canvas.addSubview(input)
      var time = 0.0
      let clock = RadiusRowAnimationClock(now: { time }, automaticallyDriven: false)
      let suite = "RadiusCollapsedGroup.\(UUID().uuidString)"
      let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
      defer { defaults.removePersistentDomain(forName: suite) }
      var intents: [[String: Any]] = []
      let controller = RadiusNativeBrowserShellController(sourceView: source, state: state(collapsed: false),
        intentDelivery: .legacyJSON { intents.append($0) }, sidebarPreferenceStore: .init(defaults: defaults),
        motionCoordinator: .init(rowClock: clock))
      controller.debugSetReducedMotion(reduced)
      XCTAssertTrue(controller.attach())
      defer { controller.detach() }
      canvas.layoutSubtreeIfNeeded()
      func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
      func row(_ id: String) -> RadiusNativeTabRowView? {
        descendants(canvas).compactMap { $0 as? RadiusNativeTabRowView }.first { $0.item.id == id }
      }
      XCTAssertTrue(try XCTUnwrap(row("slot:tab:2")).item.active)
      XCTAssertTrue(window.makeFirstResponder(input))
      let responder = window.firstResponder
      controller.update(state: state())
      for delta in [0.0, 0.11, 0.12] {
        time += delta; clock.advance(); canvas.layoutSubtreeIfNeeded()
        XCTAssertTrue(window.firstResponder === responder)
      }
      XCTAssertEqual(clock.activeCount, 0)
      XCTAssertNil(row("slot:tab:1"))
      XCTAssertNil(row("slot:tab:2"))
      XCTAssertNil(row("slot:tab:3"))
      // Reverse an expansion mid-flight. No selected child should linger.
      controller.update(state: state(collapsed: false))
      time += 0.03; clock.advance()
      controller.update(state: state())
      time += 0.23; clock.advance(); canvas.layoutSubtreeIfNeeded()
      XCTAssertNil(row("slot:tab:2"))
      XCTAssertTrue(window.firstResponder === responder)
      XCTAssertEqual(clock.activeCount, 0)
      XCTAssertTrue(intents.isEmpty, "Presentation must not emit selection or group mutations")
      XCTAssertFalse(window.isVisible)
    }
  }
}
