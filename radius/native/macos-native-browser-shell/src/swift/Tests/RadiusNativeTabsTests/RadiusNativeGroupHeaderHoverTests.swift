import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeGroupHeaderHoverTests: XCTestCase {
  private final class HoverWindow: NSWindow {
    var pointer = NSPoint(x: -100, y: -100)
    var reportsKey = true
    override var isKeyWindow: Bool { reportsKey }
    override var mouseLocationOutsideOfEventStream: NSPoint { pointer }
  }

  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  private func withShell(project: Bool = true, collapsed: Bool = false, _ body: (RadiusNativeBrowserShellController, HoverWindow,
    [RadiusNativeGroupHeaderView], [RadiusNativeTabRowView]) throws -> Void) throws {
    _ = NSApplication.shared
    let window = HoverWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 640),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let canvas = try XCTUnwrap(window.contentView)
    let source = NSView(frame: canvas.bounds)
    canvas.addSubview(source)
    let suite = "GroupHeaderHover.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    let groups = (1...3).map {
      RadiusNativeTabGroup(id: "group-\($0)", name: "Worktree \($0)", tabIds: [$0],
        collapsed: collapsed, projectId: project ? "project" : nil)
    }
    let state = RadiusNativeBrowserShellState(shellId: suite, activeTabId: 1, sidebarWidth: 300,
      tabs: (1...3).map { .init(tabId: $0, title: "Chat \($0)", active: $0 == 1) },
      tabGroups: groups, tabSections: project ? [.init(id: "project", title: "Project", groupIds: groups.map(\.id))] : [])
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { _ in }, sidebarPreferenceStore: .init(defaults: defaults), applicationIsActive: { true })
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer {
      controller.detach(); window.close(); defaults.removePersistentDomain(forName: suite)
    }
    canvas.layoutSubtreeIfNeeded()
    let views = descendants(canvas)
    let headers = views.compactMap { $0 as? RadiusNativeGroupHeaderView }
    let tabs = views.compactMap { $0 as? RadiusNativeTabRowView }.filter { $0.item.kind == .tab }
    XCTAssertEqual(headers.count, 3)
    XCTAssertEqual(tabs.count, collapsed ? 1 : 3, "The active tab remains visible in a collapsed group")
    try body(controller, window, headers, tabs)
    XCTAssertFalse(window.isVisible, "Do not show a window or move the user's pointer")
  }

  private func move(to view: NSView, controller: RadiusNativeBrowserShellController,
    window: HoverWindow) throws {
    window.pointer = view.convert(.init(x: view.bounds.midX, y: view.bounds.midY), to: nil)
    let event = try XCTUnwrap(NSEvent.mouseEvent(with: .mouseMoved, location: window.pointer,
      modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
      eventNumber: 1, clickCount: 0, pressure: 0))
    XCTAssertTrue(controller.handleSidebarOverlayEvent(event) === event)
  }

  private func assertControls(_ headers: [RadiusNativeGroupHeaderView], visible: Int?,
    file: StaticString = #filePath, line: UInt = #line) {
    for (index, header) in headers.enumerated() {
      for button in header.accessibleControls.dropFirst() {
        XCTAssertEqual(button.alphaValue, index == visible ? 1 : 0, file: file, line: line)
      }
    }
  }

  func testDisclosureIdleHoverAndKeyboardFocusPreserveAccessibilityAndGeometry() throws {
    for project in [false, true] {
      for collapsed in [false, true] {
        try withShell(project: project, collapsed: collapsed) { controller, window, headers, _ in
          let header = headers[0]
          let row = try XCTUnwrap(header.superview as? RadiusNativeTabRowView)
          let disclosure = try XCTUnwrap(header.accessibleControls.first {
            $0.accessibilityIdentifier().hasSuffix(".disclosure") })
          let frame = disclosure.frame
          let hitPoint = disclosure.convert(.init(x: disclosure.bounds.midX, y: disclosure.bounds.midY), to: row)
          XCTAssertTrue(window.makeFirstResponder(nil)); header.refreshFocus()
          assertControls(headers, visible: nil)
          XCTAssertFalse(header.hitTest(hitPoint) === disclosure)
          XCTAssertFalse(disclosure.isHidden, "Opacity-hidden controls remain AX reachable")
          XCTAssertTrue(disclosure.isEnabled)
          try move(to: header, controller: controller, window: window)
          assertControls(headers, visible: 0)
          XCTAssertTrue(header.hitTest(hitPoint) === disclosure)
          header.setPointerHovered(false)
          assertControls(headers, visible: nil)
          for focus in [row as NSView, disclosure] {
            XCTAssertTrue(window.makeFirstResponder(focus)); header.refreshFocus()
            XCTAssertEqual(disclosure.alphaValue, 1, "Keyboard/AX focus reveals disclosure without hover")
            XCTAssertTrue(header.hitTest(hitPoint) === disclosure)
          }
          XCTAssertEqual(disclosure.accessibilityLabel(), collapsed ? "Expand tab group" : "Collapse tab group")
          XCTAssertTrue(header.accessibleControls.contains { $0 === disclosure })
          XCTAssertTrue(window.makeFirstResponder(nil)); header.refreshFocus()
          assertControls(headers, visible: nil)
          XCTAssertEqual(disclosure.frame, frame)
        }
      }
    }
  }

  func testTrackingAreasStayWithinEachHeaderDespiteUnclippedSidebar() throws {
    try withShell { _, window, headers, tabs in
      window.pointer = tabs[1].convert(.init(x: 60, y: tabs[1].bounds.midY), to: nil)
      for header in headers {
        header.updateTrackingAreas()
        let area = try XCTUnwrap(header.trackingAreas.first { $0.owner as AnyObject? === header })
        XCTAssertFalse(area.options.contains(.inVisibleRect),
          "Unclipped native headers have a visibleRect larger than their own bounds: \(header.visibleRect), bounds: \(header.bounds)")
        XCTAssertEqual(area.rect, header.bounds.intersection(header.visibleRect))
      }
      assertControls(headers, visible: nil)
    }
  }

  func testMouseMovementRevealsOnlyTheHoveredGroupBeforeAnySidebarClick() throws {
    try withShell { controller, window, headers, tabs in
      assertControls(headers, visible: nil)
      for index in [0, 1, 2, 1, 0] {
        try move(to: headers[index], controller: controller, window: window)
        assertControls(headers, visible: index)
        try move(to: tabs[index], controller: controller, window: window)
        assertControls(headers, visible: nil)
        XCTAssertTrue(tabs[index].debugIsPointerHovered, "Tab close hover must keep working")
      }
    }
  }

  func testMouseFocusedGroupHidesCloseAfterLeavingAndReentering() throws {
    try withShell(project: false) { controller, window, headers, tabs in
      let header = headers[0]
      let row = try XCTUnwrap(header.superview as? RadiusNativeTabRowView)
      let close = try XCTUnwrap(header.accessibleControls.last)
      for _ in 0..<3 {
        try move(to: header, controller: controller, window: window)
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
          let event = try XCTUnwrap(NSEvent.mouseEvent(with: type, location: window.pointer,
            modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
            eventNumber: 1, clickCount: 1, pressure: 0))
          if type == .leftMouseDown { row.mouseDown(with: event) } else { row.mouseUp(with: event) }
        }
        XCTAssertTrue(window.firstResponder === row)
        XCTAssertEqual(close.alphaValue, 1)
        try move(to: tabs[0], controller: controller, window: window)
        header.refreshFocus()
        XCTAssertEqual(close.alphaValue, 0, "Pointer-acquired focus must not latch the close button")
        XCTAssertNil(header.hitTest(header.convert(
          NSPoint(x: close.frame.midX, y: close.frame.midY), to: row)))
      }
    }
  }

  func testKeyboardActivationAndFocusRoundTripRevealCloseWithoutHover() throws {
    try withShell(project: false) { _, window, headers, _ in
      let header = headers[0]
      let row = try XCTUnwrap(header.superview as? RadiusNativeTabRowView)
      let close = try XCTUnwrap(header.accessibleControls.last)
      let down = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: .zero,
        modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
        eventNumber: 1, clickCount: 1, pressure: 0))
      row.mouseDown(with: down)
      header.refreshFocus()
      XCTAssertEqual(close.alphaValue, 0)
      let key = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
        timestamp: 2, windowNumber: window.windowNumber, context: nil, characters: "\r",
        charactersIgnoringModifiers: "\r", isARepeat: false, keyCode: 36))
      row.keyDown(with: key)
      XCTAssertEqual(close.alphaValue, 1, "Keyboard activation intentionally reveals the action")

      row.mouseDown(with: down)
      header.refreshFocus()
      XCTAssertEqual(close.alphaValue, 0)
      XCTAssertTrue(window.makeFirstResponder(nil))
      XCTAssertTrue(window.makeFirstResponder(row))
      header.refreshFocus()
      XCTAssertEqual(close.alphaValue, 1, "Fresh keyboard/AX focus is not suppressed by an earlier click")
    }
  }

  func testPointerFocusedToggleHidesCloseButControlTraversalRevealsIt() throws {
    try withShell(project: false) { _, window, headers, _ in
      let header = headers[0]
      let toggle = try XCTUnwrap(header.accessibleControls.first as? RadiusNativeTabChromeButton)
      let close = try XCTUnwrap(header.accessibleControls.last)
      XCTAssertTrue(window.makeFirstResponder(toggle))
      let down = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: .zero,
        modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
        eventNumber: 1, clickCount: 1, pressure: 0))
      // The real button forwards this before entering NSButton's tracking loop.
      toggle.onInput?(down)
      header.refreshFocus()
      XCTAssertEqual(close.alphaValue, 0)
      header.setPointerHovered(true)
      XCTAssertEqual(close.alphaValue, 1)
      header.setPointerHovered(false)
      XCTAssertEqual(close.alphaValue, 0)
      XCTAssertTrue(window.makeFirstResponder(close))
      header.refreshFocus()
      XCTAssertEqual(close.alphaValue, 1)
      XCTAssertTrue(window.makeFirstResponder(nil))
      header.refreshFocus()
      XCTAssertEqual(close.alphaValue, 0)
    }
  }

  func testProjectDisclosureHidesAfterPointerClickAndReappearsWithKeyboardFocus() throws {
    try withShell { controller, window, headers, tabs in
      let header = headers[0]
      let disclosure = try XCTUnwrap(header.accessibleControls.first {
        $0.accessibilityIdentifier().hasSuffix(".disclosure")
      } as? RadiusNativeTabChromeButton)
      try move(to: header, controller: controller, window: window)
      let down = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: window.pointer,
        modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
        eventNumber: 1, clickCount: 1, pressure: 0))
      XCTAssertTrue(window.makeFirstResponder(disclosure))
      disclosure.onInput?(down)
      disclosure.performClick(nil)
      XCTAssertEqual(disclosure.alphaValue, 1)

      try move(to: tabs[0], controller: controller, window: window)
      XCTAssertTrue(window.firstResponder === disclosure)
      XCTAssertEqual(disclosure.alphaValue, 0)

      XCTAssertTrue(window.makeFirstResponder(nil))
      XCTAssertTrue(window.makeFirstResponder(disclosure))
      header.refreshFocus()
      XCTAssertEqual(disclosure.alphaValue, 1)
    }
  }

  func testKeyWindowRefreshCannotRevealControlsForUnrelatedHeaders() throws {
    try withShell { controller, window, headers, tabs in
      try move(to: tabs[1], controller: controller, window: window)
      NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: window)
      assertControls(headers, visible: nil)
      try move(to: headers[1], controller: controller, window: window)
      NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: window)
      assertControls(headers, visible: 1)
      window.reportsKey = false
      NotificationCenter.default.post(name: NSWindow.didResignKeyNotification, object: window)
      assertControls(headers, visible: nil)
    }
  }

  /// Opt-in compositor recording of production AppKit views. Pointer samples
  /// stay process-local; the user's cursor, focus and browser profile are untouched.
  func testLiveHoverRecordingWithoutSidebarClicks() throws {
    let environment = ProcessInfo.processInfo.environment
    guard let text = environment["CODEX_VIRTUAL_DISPLAY_ID"], let displayID = UInt32(text),
      let output = environment["RADIUS_GROUP_HOVER_CAPTURE"],
      let recorder = environment["RADIUS_GROUP_HOVER_RECORDER"] else {
      throw XCTSkip("Requires an owned virtual display and capture recorder")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let frontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier
    try withShell { controller, window, headers, tabs in
      let canvas = try XCTUnwrap(window.contentView)
      window.setFrameOrigin(.init(x: screen.frame.midX - window.frame.width / 2,
        y: screen.frame.midY - window.frame.height / 2))
      XCTAssertTrue(screen.frame.contains(window.frame))
      window.appearance = NSAppearance(named: .aqua)
      controller.debugSetReducedMotion(false)
      let title = NSTextField(labelWithString: "Sidebar hover, without a click")
      title.font = .systemFont(ofSize: 24, weight: .semibold)
      title.frame = .init(x: 350, y: 475, width: 600, height: 40)
      let detail = NSTextField(labelWithString: "Production AppKit sidebar · native regression harness\nProcess-local pointer samples · zero mouse-down events")
      detail.font = .systemFont(ofSize: 15)
      detail.maximumNumberOfLines = 2
      detail.frame = .init(x: 350, y: 415, width: 600, height: 55)
      let step = NSTextField(labelWithString: "Pointer starts outside the sidebar")
      step.font = .systemFont(ofSize: 18, weight: .medium)
      step.frame = .init(x: 350, y: 335, width: 600, height: 35)
      for label in [title, detail, step] { canvas.addSubview(label) }
      final class Pointer: NSImageView {
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
      }
      let pointer = Pointer(frame: .zero)
      pointer.image = NSCursor.arrow.image
      pointer.wantsLayer = true
      pointer.layer?.zPosition = 10_000
      canvas.addSubview(pointer)
      window.orderFront(nil)
      defer { window.orderOut(nil) }
      func settle(_ seconds: Double) {
        canvas.layoutSubtreeIfNeeded(); canvas.displayIfNeeded(); CATransaction.flush()
        RunLoop.current.run(until: Date().addingTimeInterval(seconds))
      }
      try FileManager.default.createDirectory(atPath: output, withIntermediateDirectories: true)
      let capture = Process()
      capture.executableURL = URL(fileURLWithPath: recorder)
      capture.arguments = ["--display-id", text, "--output-dir", output, "--duration", "16", "--fps", "60", "--codec", "hevc"]
      let log = URL(fileURLWithPath: output).appendingPathComponent("recorder.log")
      FileManager.default.createFile(atPath: log.path, contents: nil)
      let handle = try FileHandle(forWritingTo: log)
      defer { try? handle.close() }
      capture.standardOutput = handle; capture.standardError = handle
      try capture.run()
      defer { if capture.isRunning { capture.terminate(); capture.waitUntilExit() } }
      settle(2)
      let targets: [(NSView, String, Int?)] = [
        (headers[0], "1. Hover Worktree 1: collapse and new chat appear", 0),
        (headers[1], "2. Move to Worktree 2: controls follow the pointer", 1),
        (headers[2], "3. Move to Worktree 3: no sidebar click needed", 2),
        (tabs[2], "4. Hover Chat 3: its close button still appears", nil),
        (headers[1], "5. Return to Worktree 2: controls appear again", 1),
        (detail, "6. Leave the sidebar: hover controls disappear", nil),
      ]
      for (target, caption, visible) in targets {
        step.stringValue = caption
        try move(to: target, controller: controller, window: window)
        let point = canvas.convert(window.pointer, from: nil)
        pointer.frame = .init(x: point.x - NSCursor.arrow.hotSpot.x,
          y: point.y - NSCursor.arrow.image.size.height + NSCursor.arrow.hotSpot.y,
          width: NSCursor.arrow.image.size.width, height: NSCursor.arrow.image.size.height)
        settle(1.5)
        assertControls(headers, visible: visible)
        if target === tabs[2] { XCTAssertTrue(tabs[2].debugIsPointerHovered) }
      }
      step.stringValue = "PASS · hover works before any sidebar click"
      while capture.isRunning { settle(0.1) }
      XCTAssertEqual(capture.terminationStatus, 0)
      XCTAssertTrue(screen.frame.contains(window.frame))
      XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, frontmost)
    }
  }
}
