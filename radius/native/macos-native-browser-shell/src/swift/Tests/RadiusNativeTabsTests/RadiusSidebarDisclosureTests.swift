import AppKit
import XCTest
@testable import RadiusNativeTabs

/// A folder opens and closes like a drawer: its chats stay in place and are
/// clipped to the folder's moving edge, so no row draws across a chat that is
/// still visible. Other group transitions keep the 80 ms interaction timing.
@MainActor
final class RadiusSidebarDisclosureTests: XCTestCase {
  private func state(rootCollapsed: Bool = false, worktreeCollapsed: Bool = false,
                     extraGroup: Bool = false) -> RadiusNativeBrowserShellState {
    var groups: [RadiusNativeTabGroup] = [
      .init(id: "root", name: "inspector", tabIds: [1, 2, 3], collapsed: rootCollapsed,
        pinned: true, kind: "project-chat", projectId: "p"),
      .init(id: "wt", name: "feature-worktree", tabIds: [4, 5, 6, 7], collapsed: worktreeCollapsed,
        pinned: true, kind: "project-chat", projectId: "p", workspaceKind: "worktree"),
      .init(id: "other", name: "other-project", tabIds: [8],
        pinned: true, kind: "project-chat", projectId: "q"),
    ]
    if extraGroup { groups.append(.init(id: "loose", name: "Loose", tabIds: [9])) }
    return .init(shellId: "folder-drawer", activeTabId: 2, sidebarWidth: 290,
      tabs: (1...10).map { .init(tabId: $0, title: "Chat \($0)", active: $0 == 2) },
      tabGroups: groups,
      tabSections: [
        .init(id: "p", title: "inspector", groupIds: ["root", "wt"]),
        .init(id: "q", title: "other-project", groupIds: ["other"]),
      ])
  }

  private func scene(_ state: RadiusNativeBrowserShellState) -> RadiusSidebarScene {
    RadiusSidebarSceneBuilder.build(state: state, style: .sidebarBrowser)
  }

  func testOnlyOpeningOrClosingAFolderIsADisclosure() {
    let open = scene(state())
    XCTAssertTrue(RadiusSidebarGroupTransition.isDisclosureChange(from: open, to: scene(state(worktreeCollapsed: true))))
    XCTAssertTrue(RadiusSidebarGroupTransition.isDisclosureChange(from: scene(state(rootCollapsed: true)), to: open))
    XCTAssertFalse(RadiusSidebarGroupTransition.isDisclosureChange(from: open, to: open))
    XCTAssertFalse(RadiusSidebarGroupTransition.isDisclosureChange(from: nil, to: open))
    XCTAssertFalse(RadiusSidebarGroupTransition.isDisclosureChange(from: open, to: scene(state(extraGroup: true))))
  }

  func testDisclosureTimingIsScopedToFolders() {
    let defaults = RadiusNativeMotionConfiguration.radiusDefaults
    XCTAssertEqual(defaults.groupTransitionDurationMilliseconds, 80)
    XCTAssertEqual(defaults.rowEasing, .standard)
    XCTAssertEqual(defaults.groupFadeFraction, 1)
    let disclosure = defaults.forGroupDisclosure
    XCTAssertEqual(disclosure.groupTransitionDurationMilliseconds, 220)
    XCTAssertEqual(disclosure.rowEasing, .disclosure)
    XCTAssertEqual(disclosure.groupFadeFraction, 0.7)
    // Derived configurations keep the curve they were made from.
    XCTAssertEqual(disclosure.forTabRowTransitions.rowEasing, .disclosure)
    XCTAssertEqual(disclosure.respectingReducedMotion(true).groupFadeFraction, 0.7)
    XCTAssertEqual(defaults.forTabRowTransitions.rowEasing, .standard)
  }

  func testVisibleBandFollowsTheFolderEdgeAndTheKeptChat() {
    let surface = CGRect(x: 0, y: 0, width: 260, height: 100)
    let band = RadiusSidebarDisclosureClip.visibleBand
    // Fully inside: no clip.
    XCTAssertNil(band(CGRect(x: 8, y: 40, width: 240, height: 30), surface, 34, nil))
    // Crossing the closing edge: only the part above it draws.
    XCTAssertEqual(band(CGRect(x: 8, y: 80, width: 240, height: 30), surface, 34, nil),
      CGRect(x: 8, y: 80, width: 240, height: 20))
    // Below the edge: nothing draws.
    XCTAssertEqual(band(CGRect(x: 8, y: 120, width: 240, height: 30), surface, 34, nil)?.height, 0)
    // Never over the folder row.
    XCTAssertEqual(band(CGRect(x: 8, y: 20, width: 240, height: 30), surface, 34, nil),
      CGRect(x: 8, y: 34, width: 240, height: 16))
    // Above the kept chat: cut at its top. Below it: start at its bottom.
    let kept = CGRect(x: 8, y: 50, width: 240, height: 30)
    XCTAssertEqual(band(CGRect(x: 8, y: 34, width: 240, height: 30), surface, 34, kept),
      CGRect(x: 8, y: 34, width: 240, height: 16))
    XCTAssertEqual(band(CGRect(x: 8, y: 70, width: 240, height: 30), surface, 34, kept),
      CGRect(x: 8, y: 80, width: 240, height: 20))
  }

  private final class Fixture {
    let window: NSWindow
    let canvas: NSView
    let controller: RadiusNativeBrowserShellController
    let clock: RadiusRowAnimationClock
    let defaults: UserDefaults
    let suite = "FolderDrawer.\(UUID().uuidString)"
    var time = 0.0

    @MainActor init(reducedMotion: Bool = false, initial: RadiusNativeBrowserShellState) throws {
      _ = NSApplication.shared
      window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 900),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      canvas = NSView(frame: .init(x: 0, y: 0, width: 1000, height: 900))
      window.contentView = canvas
      let source = NSView(frame: canvas.bounds); canvas.addSubview(source)
      weak var timeRef: Fixture?
      clock = RadiusRowAnimationClock(now: { timeRef?.time ?? 0 }, automaticallyDriven: false)
      defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
      controller = RadiusNativeBrowserShellController(sourceView: source, state: initial,
        intentDelivery: .legacyJSON { _ in }, sidebarPreferenceStore: .init(defaults: defaults),
        motionCoordinator: .init(rowClock: clock))
      timeRef = self
      controller.debugSetReducedMotion(true)
      XCTAssertTrue(controller.attach())
      canvas.layoutSubtreeIfNeeded()
      controller.debugSetReducedMotion(reducedMotion)
    }

    @MainActor func close() {
      controller.detach()
      XCTAssertFalse(window.isVisible, "Tests must not show on the user's desktop")
      window.close()
      defaults.removePersistentDomain(forName: suite)
    }

    @MainActor func tick(_ seconds: Double = 1.0 / 120.0) {
      time += seconds; clock.advance(); canvas.layoutSubtreeIfNeeded()
    }

    @MainActor func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    @MainActor var rows: [RadiusNativeTabRowView] { descendants(canvas).compactMap { $0 as? RadiusNativeTabRowView } }
    @MainActor func row(_ id: String) -> RadiusNativeTabRowView? { rows.first { $0.item.id == id } }
    @MainActor func surface(_ groupID: String) -> NSView? {
      descendants(canvas).first { $0.identifier?.rawValue == "radius.native-shell.group-surface.\(groupID)" }
    }
    /// The part of a row that may draw, in `view`'s coordinates.
    @MainActor func drawn(_ row: NSView, in view: NSView) -> CGRect {
      guard row.alphaValue > 0.001 else { return .null }
      guard let mask = row.layer?.mask else { return row.convert(row.bounds, to: view) }
      return row.convert(row.convertFromLayer(mask.frame).intersection(row.bounds), to: view)
    }
  }

  private func assertNoRowDrawsAcrossAnother(_ f: Fixture, folder: String,
                                             file: StaticString = #filePath, line: UInt = #line) throws {
    let doc = try XCTUnwrap(f.surface(folder)?.superview)
    let all = f.rows.filter { $0.superview != nil }
    for a in all where a.item.groupId == folder && a.item.kind == .tab {
      let drawnA = f.drawn(a, in: doc)
      guard !drawnA.isNull, drawnA.height > 0.5 else { continue }
      for b in all where b !== a && b.item.kind != .groupSpacer {
        let drawnB = f.drawn(b, in: doc)
        guard !drawnB.isNull else { continue }
        let overlap = drawnA.intersection(drawnB)
        XCTAssertFalse(!overlap.isNull && overlap.height > 0.5,
          "\(a.item.id) and \(b.item.id) draw over each other at t=\(f.time)", file: file, line: line)
      }
    }
  }

  func testClosingAFolderWithoutItsSelectionClipsItsChatsUnderTheEdge() throws {
    let f = try Fixture(initial: state())
    defer { f.close() }
    f.controller.update(state: state(worktreeCollapsed: true))
    var clipped = false
    for _ in 0..<26 {
      f.tick()
      clipped = clipped || f.rows.contains { $0.item.groupId == "wt" && $0.layer?.mask != nil }
      try assertNoRowDrawsAcrossAnother(f, folder: "wt")
    }
    XCTAssertTrue(clipped, "the closing edge clips the folder's chats")
    XCTAssertGreaterThan(f.clock.activeCount, 0, "the 220 ms drawer is still moving before its deadline")
    f.tick(0.01)
    XCTAssertEqual(f.clock.activeCount, 0)
    XCTAssertNil(f.row("slot:tab:4"))
    XCTAssertTrue(f.rows.allSatisfy { $0.layer?.mask == nil }, "settled rows are never clipped")
  }

  func testClosingAFolderHidesTheSelectedRowAndOpeningRestoresIt() throws {
    let f = try Fixture(initial: state())
    defer { f.close() }
    let start = try XCTUnwrap(f.row("slot:tab:2")).frame
    f.controller.update(state: state(rootCollapsed: true))
    for _ in 0..<27 {
      f.tick()
      try assertNoRowDrawsAcrossAnother(f, folder: "root")
    }
    XCTAssertEqual(f.clock.activeCount, 0)
    XCTAssertNil(f.row("slot:tab:2"))
    XCTAssertTrue(f.rows.allSatisfy { $0.layer?.mask == nil })
    // Opening again is the same drawer in reverse.
    f.controller.update(state: state())
    for _ in 0..<27 {
      f.tick()
      try assertNoRowDrawsAcrossAnother(f, folder: "root")
    }
    let restored = try XCTUnwrap(f.row("slot:tab:2"))
    XCTAssertTrue(restored.item.active)
    XCTAssertEqual(restored.frame, start)
    XCTAssertTrue(f.rows.allSatisfy { $0.layer?.mask == nil })
  }

  func testARowsDetachedHoverFillIsClippedWithTheRow() throws {
    let document = NSView(frame: .init(x: 0, y: 0, width: 300, height: 300))
    document.wantsLayer = true
    let surface = RadiusNativeGroupSurfaceView(frame: .init(x: 0, y: 0, width: 300, height: 100))
    document.addSubview(surface)
    // The document is not flipped and the surface is: this row spans surface
    // y 80...120, across the drawer's bottom edge at 100.
    let row = NSView(frame: .init(x: 10, y: -20, width: 280, height: 40)); row.wantsLayer = true
    let fill = NSView(frame: row.frame); fill.wantsLayer = true
    document.addSubview(fill); document.addSubview(row)
    let clip = RadiusSidebarDisclosureClip()
    clip.update([.init(surface: surface, header: nil, anchor: nil,
      members: [.init(row: row, companions: [fill])])])
    for view in [row, fill] {
      let mask = try XCTUnwrap(view.layer?.mask, "the fill beside the row is clipped too")
      let drawn = view.convert(view.convertFromLayer(mask.frame).intersection(view.bounds), to: surface)
      XCTAssertEqual(drawn.minY, 80, accuracy: 0.5)
      XCTAssertEqual(drawn.maxY, 100, accuracy: 0.5, "nothing draws below the drawer edge")
    }
    clip.clear()
    XCTAssertNil(row.layer?.mask)
    XCTAssertNil(fill.layer?.mask)
  }

  func testReducedMotionNeverClips() throws {
    let f = try Fixture(reducedMotion: true, initial: state())
    defer { f.close() }
    f.controller.update(state: state(worktreeCollapsed: true))
    XCTAssertTrue(f.rows.allSatisfy { $0.layer?.mask == nil })
    f.tick()
    XCTAssertEqual(f.clock.activeCount, 0)
    XCTAssertTrue(f.rows.allSatisfy { $0.layer?.mask == nil })
  }
}
