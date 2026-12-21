import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusSidebarGroupTransitionTests: XCTestCase {
  private final class Canvas: NSView {
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
      NSColor(calibratedWhite: 0.9, alpha: 1).setFill(); bounds.fill()
    }
  }

  private func state(group: String? = nil, project: Bool = false, collapsed: Bool = false,
                     section: Bool = false, title: String = "New Chat", split: Bool = false,
                     active: Int = 1) -> RadiusNativeBrowserShellState {
    .init(shellId: "group-motion", activeTabId: active, sidebarWidth: 290,
      tabs: [.init(tabId: 1, title: title, active: active == 1), .init(tabId: 2, title: "Documentation", active: active == 2),
        .init(tabId: 3, title: "Other tab", active: active == 3)],
      tabGroups: group.map { [.init(id: $0, name: "Project", tabIds: split ? [1, 2] : [1],
        collapsed: collapsed, pinned: project, kind: project ? "project-chat" : nil,
        projectId: project ? "owned-project" : nil)] } ?? [],
      tabSections: section ? [.init(id: "project-section", title: "Project", groupIds: [group ?? "g"])] : [],
      splitLayout: split ? .init(slots: [.init(id: "pair", root: .split(id: "pair-root", axis: .horizontal,
        children: [.leaf(id: "a", tabId: 1), .leaf(id: "b", tabId: 2)], sizes: [0.5, 0.5]))], activeSlotId: "pair") : .init())
  }

  private func scene(_ state: RadiusNativeBrowserShellState) -> RadiusSidebarScene {
    RadiusSidebarSceneBuilder.build(state: state, style: .sidebarBrowser)
  }

  func testOnlyStructuralGroupChangesUseCoordinatedTiming() {
    let plain = scene(state())
    let grouped = scene(state(group: "g"))
    let project = scene(state(group: "g", project: true))
    XCTAssertFalse(RadiusSidebarGroupTransition.isStructuralChange(from: nil, to: project))
    XCTAssertTrue(RadiusSidebarGroupTransition.isStructuralChange(from: plain, to: grouped))
    XCTAssertTrue(RadiusSidebarGroupTransition.isStructuralChange(from: grouped, to: plain))
    XCTAssertTrue(RadiusSidebarGroupTransition.isStructuralChange(from: grouped, to: project))
    XCTAssertTrue(RadiusSidebarGroupTransition.isStructuralChange(from: grouped, to: scene(state(group: "g", collapsed: true))))
    // Project sections no longer draw a header row, so section membership alone
    // adds nothing to animate.
    XCTAssertFalse(RadiusSidebarGroupTransition.isStructuralChange(from: project, to: scene(state(group: "g", project: true, section: true))))
    XCTAssertFalse(RadiusSidebarGroupTransition.isStructuralChange(from: grouped, to: scene(state(group: "g", title: "Updated title"))))
    XCTAssertFalse(RadiusSidebarGroupTransition.isStructuralChange(from: plain, to: scene(state(title: "Updated title"))))
    XCTAssertEqual(RadiusNativeMotionConfiguration.radiusDefaults.forTabRowTransitions.rowDurationMilliseconds, 80)
    XCTAssertEqual(RadiusNativeMotionConfiguration.radiusDefaults.groupTransitionDurationMilliseconds, 80)
  }

  func testContainerOriginUsesPresentedMembersAndNeverTheWindowOrigin() throws {
    let next = scene(state(group: "g", project: true))
    let member = try XCTUnwrap(next.rows.first { $0.kind == .tab && $0.groupId == "g" })
    let inFlight = CGRect(x: 12, y: 93, width: 261, height: 34)
    let fallback = CGRect(x: 8, y: 12, width: 280, height: 34)
    XCTAssertEqual(RadiusSidebarGroupTransition.sourceFrame(groupID: "g", rows: next.rows,
      presentedFrames: [member.id: inFlight], fallback: fallback), inFlight)
    XCTAssertEqual(RadiusSidebarGroupTransition.sourceFrame(groupID: "empty", rows: next.rows,
      presentedFrames: [:], fallback: fallback), fallback)
  }

  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  private func withController(initial: RadiusNativeBrowserShellState, allowPointerIntents: Bool = false,
    _ body: (RadiusNativeBrowserShellController, Canvas, RadiusRowAnimationClock, (Double) -> Void) throws -> Void) throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 680),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let canvas = Canvas(frame: .init(x: 0, y: 0, width: 900, height: 680))
    window.contentView = canvas
    let source = NSView(frame: canvas.bounds); canvas.addSubview(source)
    var time = 0.0
    let clock = RadiusRowAnimationClock(now: { time }, automaticallyDriven: false)
    let suite = "RadiusGroupMotion.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    var intents: [[String: Any]] = []
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: initial,
      intentDelivery: .legacyJSON { intents.append($0) }, sidebarPreferenceStore: .init(defaults: defaults),
       motionCoordinator: .init(rowClock: clock))
    controller.debugSetReducedMotion(false)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    canvas.layoutSubtreeIfNeeded()
    try body(controller, canvas, clock, { elapsed in time += elapsed; clock.advance(); canvas.layoutSubtreeIfNeeded() })
    if !allowPointerIntents {
      XCTAssertTrue(intents.isEmpty, "Animation cannot create another group command or change focus")
    }
    XCTAssertFalse(window.isVisible)
  }

  private func row(_ canvas: NSView, id: String) throws -> RadiusNativeTabRowView {
    try XCTUnwrap(descendants(canvas).compactMap { $0 as? RadiusNativeTabRowView }.first { $0.item.id == id })
  }

  private func surface(_ canvas: NSView, groupID: String) -> NSView? {
    descendants(canvas).first { $0.identifier?.rawValue == "radius.native-shell.group-surface.\(groupID)" }
  }

  func testProjectAttachmentMovesTheSameTabHeaderAndContainerOnOneClock() throws {
    for split in [false, true] {
      let initial = state(split: split)
      let attached = state(group: "g", project: true, section: true, split: split)
      let final = scene(attached)
      let member = try XCTUnwrap(final.rows.first { $0.kind == .tab && $0.groupId == "g" })
      try withController(initial: initial) { controller, canvas, clock, advance in
        let tab = try row(canvas, id: member.id)
        let from = tab.frame
        controller.update(state: attached)
        let background = try XCTUnwrap(surface(canvas, groupID: "g"))
        let header = try row(canvas, id: "group:g")
        let backgroundTarget = try XCTUnwrap(final.groupSurfaces.first?.frame)
        XCTAssertTrue(try row(canvas, id: member.id) === tab)
        XCTAssertEqual(tab.frame, from, "Never reset the surviving member to its destination")
        XCTAssertEqual(background.frame, from)
        XCTAssertEqual(header.frame.minY, from.minY)
        XCTAssertEqual(background.alphaValue, 0)
        XCTAssertTrue(clock.activeCount > 0)
        try capture(canvas, name: "\(split ? "split" : "tab")-000")
        advance(0.03)
        XCTAssertNotEqual(tab.frame, from)
        XCTAssertNotEqual(tab.frame, member.frame)
        let progress = (tab.frame.minY - from.minY) / (member.frame.minY - from.minY)
        XCTAssertGreaterThan(progress, 0); XCTAssertLessThan(progress, 1)
        let backgroundProgress = (background.frame.minY - from.minY) / (backgroundTarget.minY - from.minY)
        XCTAssertEqual(progress, backgroundProgress, accuracy: 0.0001)
        XCTAssertEqual(background.alphaValue, progress, accuracy: 0.0001)
        XCTAssertEqual(header.alphaValue, progress, accuracy: 0.0001)
        try capture(canvas, name: "\(split ? "split" : "tab")-030")
        let presented = tab.frame, presentedBackground = background.frame, presentedAlpha = background.alphaValue
        controller.update(state: state(group: "g", project: true, section: true, title: "Renamed during movement", split: split), animated: false)
        XCTAssertEqual(tab.frame, presented)
        XCTAssertEqual(background.frame, presentedBackground)
        XCTAssertEqual(background.alphaValue, presentedAlpha)
        advance(0.03)
        try capture(canvas, name: "\(split ? "split" : "tab")-060")
        advance(0.03)
        XCTAssertEqual(tab.frame, member.frame)
        XCTAssertEqual(background.frame, backgroundTarget)
        XCTAssertEqual(background.alphaValue, 1)
        XCTAssertEqual(clock.activeCount, 0)
        XCTAssertEqual(controller.state.activeTabId, 1)
        XCTAssertEqual(controller.state.tabGroups.map(\.id), ["g"])
        try capture(canvas, name: "\(split ? "split" : "tab")-090")
      }
    }
  }

  func testInterruptedAttachDetachReattachKeepsCurrentFramesAndRejectsOldRemovals() throws {
    try withController(initial: state()) { controller, canvas, clock, advance in
      controller.update(state: state(group: "g", project: true, section: true))
      advance(0.07)
      let tab = try row(canvas, id: "slot:tab:1")
      let header = try row(canvas, id: "group:g")
      let background = try XCTUnwrap(surface(canvas, groupID: "g"))
      let beforeDetach = tab.frame
      controller.update(state: state())
      XCTAssertEqual(tab.frame, beforeDetach)
      XCTAssertTrue(surface(canvas, groupID: "g") === background)
      advance(0.04)
      let beforeReattach = tab.frame, alpha = background.alphaValue
      controller.update(state: state(group: "g", project: true, section: true))
      XCTAssertEqual(tab.frame, beforeReattach)
      XCTAssertEqual(background.alphaValue, alpha)
      XCTAssertTrue(try row(canvas, id: "group:g") === header)
      advance(0.3)
      XCTAssertEqual(clock.activeCount, 0)
      XCTAssertTrue(surface(canvas, groupID: "g") === background)
      XCTAssertEqual(background.alphaValue, 1)
      XCTAssertEqual(header.alphaValue, 1)
      controller.update(state: state())
      advance(0.04)
      XCTAssertNotNil(surface(canvas, groupID: "g"), "Container must fade rather than vanish")
      advance(0.2)
      XCTAssertNil(surface(canvas, groupID: "g"))
      XCTAssertFalse(descendants(canvas).contains { ($0 as? RadiusNativeTabRowView)?.item.id == "group:g" })
      XCTAssertEqual(clock.activeCount, 0)
    }
  }

  func testNewGroupThenImmediateCloseHasOneBoundedReflowAndNoExitSlide() throws {
    for project in [false, true] {
      let created = RadiusNativeBrowserShellState(shellId: "group-motion", activeTabId: 4, sidebarWidth: 290,
        tabs: [.init(tabId: 1, title: "New Chat"), .init(tabId: 2, title: "Documentation"),
          .init(tabId: 3, title: "Other tab"), .init(tabId: 4, title: "New Chat", active: true)],
        tabGroups: [.init(id: "new", name: "New group", tabIds: [4], pinned: project,
          projectId: project ? "owned-project" : nil)],
        tabSections: project ? [.init(id: "section", title: "Project", groupIds: ["new"])] : [])
      let createdScene = scene(created)
      let original = state()
      let originalScene = scene(original)
      try withController(initial: original) { controller, canvas, clock, advance in
        let neighbors = try [1, 2, 3].map { try row(canvas, id: "slot:tab:\($0)") }
        let origins = neighbors.map(\.frame)
        controller.update(state: created)
        let added = try row(canvas, id: "slot:tab:4")
        XCTAssertEqual(added.frame, createdScene.rows.first { $0.kind == .tab && $0.tabIds == [4] }?.frame)
        for step in 1...3 {
          advance(0.01)
          for (index, neighbor) in neighbors.enumerated() {
            let target = try XCTUnwrap(createdScene.rows.first { $0.id == neighbor.item.id }?.frame)
            XCTAssertGreaterThanOrEqual(neighbor.frame.minY, min(origins[index].minY, target.minY))
            XCTAssertLessThanOrEqual(neighbor.frame.minY, max(origins[index].minY, target.minY))
          }
          if step == 3 { try capture(canvas, name: "create-\(project)-030") }
        }
        let closingFrame = added.frame
        let interrupted = neighbors.map(\.frame)
        controller.update(state: original)
        XCTAssertEqual(added.frame, closingFrame)
        XCTAssertEqual(neighbors.map(\.frame), interrupted, "Do not snap to a previous animation endpoint")
        var previous = interrupted
        for frame in 1...9 {
          advance(0.01)
          if added.superview != nil { XCTAssertEqual(added.frame, closingFrame) }
          for (index, neighbor) in neighbors.enumerated() {
            let target = try XCTUnwrap(originalScene.rows.first { $0.id == neighbor.item.id }?.frame)
            let remaining = abs(neighbor.frame.minY - target.minY)
            XCTAssertLessThanOrEqual(remaining, abs(previous[index].minY - target.minY) + 0.000001)
            XCTAssertEqual(neighbor.frame.minX, target.minX)
            XCTAssertTrue(try row(canvas, id: neighbor.item.id) === neighbor)
            previous[index] = neighbor.frame
          }
          if frame == 5 { try capture(canvas, name: "close-\(project)-050") }
        }
        XCTAssertNil(added.superview)
        XCTAssertEqual(clock.activeCount, 0, "No delayed group/row animation tail")
        XCTAssertEqual(neighbors.map(\.frame), origins)
        XCTAssertTrue(controller.state.tabGroups.isEmpty)
        try capture(canvas, name: "closed-\(project)-090")
      }
    }
  }

  func testLiveDisplayClockSettlesGroupCreationAndRemovalWithoutNeighborOscillation() async throws {
    let env = ProcessInfo.processInfo.environment
    guard env["RADIUS_GROUP_MOTION_LIVE_VERIFY"] == "1" else {
      throw XCTSkip("Requires an explicitly leased virtual display")
    }
    let displayID = try XCTUnwrap(env["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init))
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let foregroundPID = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = NSPanel(contentRect: CGRect(x: screen.frame.minX + 40, y: screen.frame.minY + 40,
      width: 900, height: 680), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    window.hidesOnDeactivate = false
    defer { window.close() }
    XCTAssertTrue(screen.frame.contains(window.frame))
    let canvas = Canvas(frame: .init(x: 0, y: 0, width: 900, height: 680))
    window.contentView = canvas
    let source = NSView(frame: canvas.bounds)
    canvas.addSubview(source)
    let suite = "RadiusGroupLiveMotion.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let clock = RadiusRowAnimationClock()
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state(),
      intentDelivery: .legacyJSON { _ in XCTFail("Presentation cannot mutate browser state") },
      sidebarPreferenceStore: .init(defaults: defaults),
      motionCoordinator: .init(rowClock: clock))
    controller.debugSetReducedMotion(false)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    window.orderFront(nil)
    canvas.layoutSubtreeIfNeeded()
    let neighbors = try [1, 2, 3].map { try row(canvas, id: "slot:tab:\($0)") }
    let created = RadiusNativeBrowserShellState(shellId: "group-motion", activeTabId: 4, sidebarWidth: 290,
      tabs: [.init(tabId: 1, title: "New Chat"), .init(tabId: 2, title: "Documentation"),
        .init(tabId: 3, title: "Other tab"), .init(tabId: 4, title: "New Chat", active: true)],
      tabGroups: [.init(id: "live", name: "New group", tabIds: [4], pinned: true, projectId: "owned-project")],
      tabSections: [.init(id: "section", title: "Project", groupIds: ["live"])])
    var observations: [[String: Any]] = []
    for (phase, next) in [("create", created), ("close", state())] {
      let final = scene(next)
      let targets = try neighbors.map { neighbor in
        try XCTUnwrap(final.rows.first { $0.id == neighbor.item.id }?.frame)
      }
      var previous = neighbors.map(\.frame)
      let began = ProcessInfo.processInfo.systemUptime
      controller.update(state: next)
      var movedFrames = 0
      while clock.activeCount > 0 && ProcessInfo.processInfo.systemUptime - began < 0.5 {
        try await Task.sleep(nanoseconds: 5_000_000)
        canvas.layoutSubtreeIfNeeded()
        let frames = neighbors.map(\.frame)
        if frames != previous { movedFrames += 1 }
        for index in frames.indices {
          XCTAssertLessThanOrEqual(abs(frames[index].minY - targets[index].minY),
            abs(previous[index].minY - targets[index].minY) + 0.001)
          XCTAssertEqual(frames[index].minX, targets[index].minX)
        }
        observations.append(["phase": phase, "elapsedMs": (ProcessInfo.processInfo.systemUptime - began) * 1_000,
          "rowY": frames.map(\.minY), "activeAnimations": clock.activeCount])
        previous = frames
      }
      XCTAssertGreaterThan(movedFrames, 1, "Exercise real display-clock animation, not an unattached no-op")
      XCTAssertEqual(clock.activeCount, 0)
      XCTAssertEqual(neighbors.map(\.frame), targets)
      try capture(canvas, name: "live-\(phase)-settled")
    }
    if let directory = env["RADIUS_GROUP_MOTION_IMAGES"] {
      try JSONSerialization.data(withJSONObject: observations, options: [.prettyPrinted, .sortedKeys])
        .write(to: URL(fileURLWithPath: directory).appendingPathComponent("live-clock.json"))
    }
    XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foregroundPID)
  }

  func testReducedMotionFinishesPendingProjectTransitionsImmediately() throws {
    try withController(initial: state()) { controller, canvas, clock, advance in
      let attached = state(group: "g", project: true, section: true)
      controller.update(state: attached); advance(0.03)
      controller.debugSetReducedMotion(true)
      controller.update(state: attached, animated: false)
      XCTAssertEqual(clock.activeCount, 0)
      let final = scene(attached)
      XCTAssertEqual(try row(canvas, id: "slot:tab:1").frame, final.rows.first { $0.id == "slot:tab:1" }?.frame)
      XCTAssertEqual(surface(canvas, groupID: "g")?.alphaValue, 1)
      controller.update(state: state())
      XCTAssertNil(surface(canvas, groupID: "g"))
      XCTAssertEqual(clock.activeCount, 0)
    }
  }

  func testMovingBetweenGroupsAndCollapsingCanReverseWithoutReplacingTheTab() throws {
    try withController(initial: state(group: "first")) { controller, canvas, clock, advance in
      let tab = try row(canvas, id: "slot:tab:1")
      let origin = tab.frame
      controller.update(state: state(group: "second", project: true))
      XCTAssertEqual(tab.frame, origin)
      advance(0.04)
      let inFlight = tab.frame
      controller.update(state: state(group: "first"))
      XCTAssertEqual(tab.frame, inFlight)
      advance(0.3)
      XCTAssertTrue(try row(canvas, id: "slot:tab:1") === tab)
      XCTAssertEqual(tab.frame, origin)
      XCTAssertNil(surface(canvas, groupID: "second"))
      controller.update(state: state(group: "first", collapsed: true, active: 3))
      advance(0.07)
      XCTAssertGreaterThan(tab.alphaValue, 0)
      XCTAssertLessThan(tab.alphaValue, 1)
      let exiting = tab.frame
      controller.update(state: state(group: "first"))
      XCTAssertEqual(tab.frame, exiting)
      advance(0.3)
      XCTAssertTrue(try row(canvas, id: "slot:tab:1") === tab)
      XCTAssertEqual(tab.alphaValue, 1)
      XCTAssertEqual(clock.activeCount, 0)
    }
  }

  func testSectionPreviewStaysClearAcrossContrastChanges() throws {
    let view = RadiusNativeGroupSurfaceView(frame: .init(x: 0, y: 0, width: 250, height: 100))
    view.wantsLayer = true
    let layer = try XCTUnwrap(view.layer)
    for dark in [false, true] {
      view.configure(dark: dark, appearance: .radiusDefaults, showsContainer: false, cornerRadius: 8)
      for contrast in [false, true] {
        view.applyEnvironment(reduceTransparency: true, increaseContrast: contrast)
        XCTAssertNil(layer.backgroundColor)
        XCTAssertEqual(layer.borderWidth, 0)
      }
    }
  }

  func testRealDragPreviewKeepsSectionClearAndTracksPointer() throws {
    try withController(initial: state(group: "g"), allowPointerIntents: true) { controller, canvas, _, advance in
      let source = try row(canvas, id: "slot:tab:2")
      let target = try row(canvas, id: "slot:tab:1")
      let press = source.convert(CGPoint(x: 60, y: source.bounds.midY), to: nil)
      let destination = target.convert(CGPoint(x: 60, y: target.bounds.midY), to: nil)
      @MainActor func event(_ type: NSEvent.EventType, at point: CGPoint) -> NSEvent {
        NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: 0,
          windowNumber: source.window!.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
      }
      source.mouseDown(with: event(.leftMouseDown, at: press))
      source.mouseDragged(with: event(.leftMouseDragged, at: destination))
      XCTAssertEqual(controller.debugDragGhostItem?.groupId, "g")
      let beginning = try XCTUnwrap(controller.debugDragGhostFrame)
      advance(0.04)
      let middle = try XCTUnwrap(controller.debugDragGhostFrame)
      let container = try XCTUnwrap(surface(canvas, groupID: "g")?.layer)
      XCTAssertNil(container.backgroundColor)
      XCTAssertEqual(container.borderWidth, 0)
      XCTAssertEqual(middle.minX, beginning.minX, accuracy: 0.01)
      XCTAssertEqual(middle.width, beginning.width, accuracy: 0.01)
      let pointer = CGPoint(x: destination.x, y: destination.y + 2)
      source.mouseDragged(with: event(.leftMouseDragged, at: pointer))
      let moved = try XCTUnwrap(controller.debugDragGhostFrame)
      XCTAssertEqual(moved.minY, middle.minY - 2, accuracy: 0.01)
      XCTAssertEqual(moved.minX, middle.minX, accuracy: 0.01)
      advance(0.12)
      XCTAssertEqual(controller.debugDragGhostFrame?.width, target.frame.width)
      XCTAssertEqual(controller.state.tabGroups.first?.tabIds, [1], "Preview cannot commit membership")
      let escape = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero,
        modifierFlags: [], timestamp: 0, windowNumber: source.window!.windowNumber,
        context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
      source.keyDown(with: escape)
    }
  }

  private func capture(_ canvas: NSView, name: String) throws {
    guard let directory = ProcessInfo.processInfo.environment["RADIUS_GROUP_MOTION_IMAGES"] else { return }
    let crop = CGRect(x: 0, y: 75, width: 294, height: 440)
    let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 588, pixelsHigh: 880,
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    bitmap.size = crop.size
    canvas.cacheDisplay(in: crop, to: bitmap)
    try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
      .write(to: URL(fileURLWithPath: directory).appendingPathComponent("\(name).png"))
  }
}
