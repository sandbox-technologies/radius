import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusCollapsedGroupSelectionTests: XCTestCase {
  private func state(active: Int? = 2, collapsed: Bool = true, split: Bool = false,
                     project: Bool = false, closed: Int? = nil) -> RadiusNativeBrowserShellState {
    .init(shellId: "collapsed-selection", activeTabId: active, sidebarWidth: 290,
      tabs: (1...4).filter { $0 != closed }.map { .init(tabId: $0, title: "Tab \($0)", active: $0 == active) },
      tabGroups: [.init(id: "g", name: "Research", tabIds: [1, 2, 3].filter { $0 != closed }, collapsed: collapsed,
        pinned: project, kind: project ? "project-chat" : nil, projectId: project ? "project" : nil)],
      splitLayout: split ? .init(slots: [.init(id: "pair", root: .split(id: "split", axis: .horizontal,
        children: [.leaf(id: "a", tabId: 1), .leaf(id: "b", tabId: 2)], sizes: [0.3, 0.7]))],
        activeSlotId: "pair", focusedCellId: active == 1 ? "a" : "b") : .init())
  }

  private func scene(_ state: RadiusNativeBrowserShellState) -> RadiusSidebarScene {
    RadiusSidebarSceneBuilder.build(state: state, style: .sidebarBrowser)
  }

  func testCollapsedGroupRetainsOnlyTheActiveRowAndItsGlassContainer() throws {
    for project in [false, true] {
      let result = scene(state(project: project))
      let children = result.rows.filter { $0.groupId == "g" && $0.kind == .tab }
      XCTAssertEqual(children.map(\.tabIds), [[2]])
      let child = try XCTUnwrap(children.first)
      XCTAssertTrue(child.active)
      XCTAssertEqual(child.id, "slot:tab:2")
      XCTAssertTrue(result.rows.first { $0.kind == .groupHeader }?.collapsed == true)
      let surface = try XCTUnwrap(result.groupSurfaces.first)
      XCTAssertTrue(surface.frame.contains(child.frame))
      XCTAssertTrue(surface.active)
      XCTAssertEqual(surface.frame.maxY - child.frame.maxY, 4)
      if !project {
        let next = try XCTUnwrap(result.rows.first { $0.kind == .tab && $0.groupId == nil })
        XCTAssertEqual(next.frame.minY - surface.frame.maxY, 4,
          "The tighter collapsed surface must keep the usual gap to the next tab")
      }
    }
  }

  func testSelectionChangesReplaceTheVisibleRowWithoutExpandingTheGroup() {
    var cache = RadiusSidebarSceneCache()
    for active in [1, 3, 2] {
      let result = cache.build(state: state(active: active), style: .sidebarBrowser)
      XCTAssertEqual(result.rows.filter { $0.kind == .tab && $0.groupId == "g" }.map(\.tabIds), [[active]])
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
    let result = scene(state(split: true))
    let children = result.rows.filter { $0.groupId == "g" && $0.kind == .tab }
    XCTAssertEqual(children.map(\.tabIds), [[1, 2]])
    let row = try XCTUnwrap(children.first)
    XCTAssertEqual(row.id, "slot:pair")
    XCTAssertEqual(row.segments.filter(\.active).map(\.tabId), [2])
  }

  func testExpansionRestoresOriginalOrderAndRowIdentity() {
    let expanded = scene(state(collapsed: false))
    let collapsed = scene(state())
    XCTAssertEqual(expanded.rows.filter { $0.kind == .tab && $0.groupId == "g" }.map(\.tabIds), [[1], [2], [3]])
    XCTAssertEqual(collapsed.rows.first { $0.kind == .tab && $0.active }?.id,
      expanded.rows.first { $0.kind == .tab && $0.active }?.id)
  }

  func testEmptyFolderAfterCollapsedGroupCannotSplitItsHeaderFromItsSelectedRow() {
    let input = RadiusNativeBrowserShellState(shellId: "empty-folder-order", activeTabId: 2,
      tabs: (1...4).map { .init(tabId: $0, title: "Tab \($0)", active: $0 == 2) },
      tabGroups: [.init(id: "g", name: "Research", tabIds: [1, 2, 3], collapsed: true),
        .init(id: "empty", name: "Folder", tabIds: [], kind: "project-chat", emptyGroupOrderIndex: 3)])
    let rows = scene(input).rows
    XCTAssertEqual(rows.map(\.id), ["group:g", "slot:tab:2", "group-spacer:g",
      "group:empty", "group-empty:empty", "group-spacer:empty", "slot:tab:4"])
  }

  func testClosingLastProjectRowClipsItsDetachedFillAboveTabs() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 650),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let canvas = try XCTUnwrap(window.contentView)
    let source = NSView(frame: canvas.bounds)
    canvas.addSubview(source)
    var time = 0.0
    let clock = RadiusRowAnimationClock(now: { time }, automaticallyDriven: false)
    let suite = "RadiusProjectClose.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let controller = RadiusNativeBrowserShellController(sourceView: source,
      state: state(active: 3, collapsed: false, project: true),
      intentDelivery: .legacyJSON { _ in }, sidebarPreferenceStore: .init(defaults: defaults),
      motionCoordinator: .init(rowClock: clock))
    controller.debugSetReducedMotion(false)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    canvas.layoutSubtreeIfNeeded()
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    let views = descendants(canvas)
    let row = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeTabRowView }.first { $0.item.id == "slot:tab:3" })
    let fill = try XCTUnwrap(row.detachedBackgroundView)
    let surface = try XCTUnwrap(views.first { $0.identifier?.rawValue == "radius.native-shell.group-surface.g" })
    controller.update(state: state(active: 2, collapsed: false, project: true, closed: 3))
    var clipped = false
    for _ in 0..<24 {
      time += 0.005
      clock.advance()
      canvas.layoutSubtreeIfNeeded()
      guard row.superview != nil else { break }
      for view in [row, fill] {
        let band = view.layer?.mask.map { view.convertFromLayer($0.frame) } ?? view.bounds
        XCTAssertLessThanOrEqual(view.convert(band, to: surface).maxY, surface.bounds.maxY + 0.5)
        clipped = clipped || view.layer?.mask != nil
      }
    }
    XCTAssertTrue(clipped)
    XCTAssertNil(row.superview)
    XCTAssertNil(fill.window)
  }

  func testCollapseRetainsTheActualRowFocusAndInterruptibleDrawerMotion() throws {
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
      let selected = try XCTUnwrap(row("slot:tab:2"))
      XCTAssertTrue(window.makeFirstResponder(input))
      let responder = window.firstResponder
      controller.update(state: state())
      for delta in [0.0, 0.09, 0.091] {
        time += delta; clock.advance(); canvas.layoutSubtreeIfNeeded()
        XCTAssertTrue(row("slot:tab:2") === selected)
        XCTAssertEqual(selected.alphaValue, 1)
        XCTAssertFalse(selected.isHidden)
        XCTAssertTrue(window.firstResponder === responder)
      }
      XCTAssertEqual(clock.activeCount, 0)
      XCTAssertNil(row("slot:tab:1"))
      XCTAssertNil(row("slot:tab:3"))
      // Reverse an expansion mid-flight without replacing or fading selection.
      controller.update(state: state(collapsed: false))
      time += 0.03; clock.advance()
      controller.update(state: state())
      time += 0.181; clock.advance(); canvas.layoutSubtreeIfNeeded()
      XCTAssertTrue(row("slot:tab:2") === selected)
      XCTAssertEqual(selected.alphaValue, 1)
      XCTAssertEqual(clock.activeCount, 0)
      XCTAssertTrue(intents.isEmpty, "Presentation must not emit selection or group mutations")
      XCTAssertFalse(window.isVisible)
    }
  }
}
