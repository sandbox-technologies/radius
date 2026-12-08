import AppKit
import XCTest
@testable import RadiusNativeTabs

/// Exercise the actual attached sidebar row without showing a window or
/// sending global input. Optional images contain only test-owned native views.
@MainActor
final class RadiusNativeNewTabButtonTests: XCTestCase {
  private func hoverEvent(for view: NSView, entered: Bool = true) throws -> NSEvent {
    let point = view.convert(entered ? .init(x: view.bounds.midX, y: view.bounds.midY)
      : .init(x: -1, y: -1), to: nil)
    return try XCTUnwrap(NSEvent.enterExitEvent(with: entered ? .mouseEntered : .mouseExited,
      location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
      windowNumber: view.window?.windowNumber ?? 0, context: nil, eventNumber: 0, trackingNumber: 0, userData: nil))
  }

  private func withButton(dark: Bool = false, split: Bool = false, screen: NSScreen? = nil,
    _ body: (NSView, NSView, RadiusNativeTabRowView, NSWindow, () -> [String], RadiusNativeBrowserShellController) throws -> Void
  ) throws {
    let window = RadiusNativeHoverTestWindow(contentRect: .init(x: screen.map { $0.frame.minX + 60 } ?? -12000,
      y: screen.map { $0.frame.minY + 60 } ?? -12000, width: 1000, height: 600),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    defer { window.close() }
    let canvas = try XCTUnwrap(window.contentView)
    let source = NSView(frame: canvas.bounds)
    canvas.addSubview(source)
    let suite = "NewTabButtonTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    var actions: [String] = []
    let controller = RadiusNativeBrowserShellController(sourceView: source,
      state: .init(shellId: "new-tab-button", dark: dark, activeTabId: 1, sidebarWidth: 320,
        singlePaneLayout: .init(enabled: !split, targetWebContentsId: split ? nil : 1),
        splitPaneToolbars: split ? [
          .init(presentationRevision: 1, cellId: "one", tabId: 1,
            addressBarPresentation: .init(tabId: 1, url: "radius://terminal")),
          .init(presentationRevision: 1, cellId: "two", tabId: 2,
            addressBarPresentation: .init(tabId: 2, url: "radius://terminal")),
        ] : [],
        tabs: [.init(tabId: 1, title: "Selected test tab", active: true),
          .init(tabId: 2, title: "Other tab")],
        splitLayout: .init(slots: [.init(id: "slot", root: split
          ? .split(id: "split", axis: .horizontal,
            children: [.leaf(id: "one", tabId: 1), .leaf(id: "two", tabId: 2)], sizes: [0.5, 0.5])
          : .leaf(id: "one", tabId: 1))], activeSlotId: "slot", focusedCellId: "one")),
      intentHandler: { if let action = $0["action"] as? String { actions.append(action) } },
      sidebarPreferenceStore: .init(defaults: defaults), applicationIsActive: { true })
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    canvas.layoutSubtreeIfNeeded()
    func descendants(_ view: NSView) -> [NSView] {
      view.subviews.flatMap { [$0] + descendants($0) }
    }
    let views = descendants(canvas)
    let button = try XCTUnwrap(views.first {
      $0.accessibilityIdentifier() == "radius.native-shell.new-tab"
    })
    let background = try XCTUnwrap(button.subviews.first)
    let selectedTab = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeTabRowView }.first {
      $0.item.kind == .tab && $0.item.active
    })
    try body(button, background, selectedTab, window, { actions }, controller)
    if let screen { XCTAssertTrue(screen.frame.contains(window.frame)) }
    else { XCTAssertTrue(NSScreen.screens.allSatisfy { !$0.frame.intersects(window.frame) }) }
  }

  func testIdleIsTransparentAndHoverUsesTheThemeInBothAppearances() throws {
    for dark in [false, true] {
      try withButton(dark: dark) { button, background, selectedTab, _, _, _ in
        XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0,
          "New Tab is an action, not a permanently selected tab.")
        let selectedPaint = selectedTab.subviews.map { $0.layer?.backgroundColor }
        let frame = button.frame
        for hovered in [false, true, false] {
          if hovered { button.mouseEntered(with: try hoverEvent(for: button)) }
          else { button.mouseExited(with: try hoverEvent(for: button, entered: false)) }
          button.layoutSubtreeIfNeeded()
          let color = RadiusNativeTabAppearance.radiusDefaults.hoverSurface(dark: dark)
          let expected = hovered ? NSColor(srgbRed: color.red, green: color.green,
            blue: color.blue, alpha: color.alpha) : .clear
          XCTAssertEqual(background.layer?.backgroundColor, expected.cgColor)
          XCTAssertEqual(button.frame, frame)
          XCTAssertEqual(selectedTab.subviews.map { $0.layer?.backgroundColor }, selectedPaint)
          if let directory = ProcessInfo.processInfo.environment["RADIUS_NEW_TAB_BUTTON_IMAGES"] {
            let name = "\(dark ? "dark" : "light")-\(hovered ? "hover" : "idle").png"
            let url = URL(fileURLWithPath: directory).appendingPathComponent(name)
            if !FileManager.default.fileExists(atPath: url.path) {
              let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
                pixelsWide: Int(button.bounds.width) * 2, pixelsHigh: Int(button.bounds.height) * 2,
                bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
              bitmap.size = button.bounds.size
              button.cacheDisplay(in: button.bounds, to: bitmap)
              let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
              try png.write(to: url, options: .withoutOverwriting)
            }
          }
        }
      }
    }
  }

  func testRetainedNewTabHoverFollowsMouseMovementWithoutEnterExitOrClick() throws {
    try withButton { button, background, _, window, actions, controller in
      let window = try XCTUnwrap(window as? RadiusNativeHoverTestWindow)
      @MainActor func move(_ point: NSPoint) throws {
        let event = try XCTUnwrap(NSEvent.mouseEvent(with: .mouseMoved, location: point,
          modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
          windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 0, pressure: 0))
        XCTAssertTrue(event.window === window, "Pointer replay must target the fixture window")
        _ = controller.handleSidebarOverlayEvent(event)
      }
      for key in [true, false] {
        window.reportsKey = key
        XCTAssertTrue(controller.setSpacePresented(false))
        try move(button.convert(.init(x: 50, y: button.bounds.midY), to: nil))
        XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0)
        XCTAssertTrue(controller.setSpacePresented(true))
        let point = button.convert(.init(x: 50, y: button.bounds.midY), to: nil)
        let canvas = try XCTUnwrap(window.contentView)
        XCTAssertTrue(canvas.hitTest(canvas.convert(point, from: nil)) === button)
        try move(point)
        XCTAssertGreaterThan(try XCTUnwrap(background.layer?.backgroundColor?.alpha), 0)
        try move(canvas.convert(.init(x: 800, y: 300), to: nil))
        XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0)
      }
      XCTAssertTrue(actions().isEmpty, "Hover must not require or activate a click")
    }
  }

  func testRepeatedHoverClickAndAccessibilityPressDoNotLatchTheBackground() throws {
    try withButton { button, background, _, _, actions, _ in
      XCTAssertEqual(button.accessibilityRole(), .button)
      XCTAssertEqual(button.accessibilityLabel(), "New tab")
      for _ in 0..<5 {
        button.mouseEntered(with: try hoverEvent(for: button))
        XCTAssertGreaterThan(try XCTUnwrap(background.layer?.backgroundColor?.alpha), 0)
        button.mouseUp(with: NSEvent())
        button.mouseExited(with: try hoverEvent(for: button, entered: false))
        XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0)
      }
      XCTAssertEqual(actions(), Array(repeating: "new-tab", count: 5))
      XCTAssertTrue(button.accessibilityPerformPress())
      XCTAssertEqual(actions(), Array(repeating: "new-tab", count: 6))
      XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0)
    }
  }

  func testHideAndDetachClearTheTransientHover() throws {
    try withButton { button, background, _, _, _, _ in
      button.mouseEntered(with: try hoverEvent(for: button))
      button.viewDidHide()
      XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0)
      button.mouseEntered(with: try hoverEvent(for: button))
      button.removeFromSuperview()
      XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0)
    }
  }

  private func editor(in view: NSView) throws -> RadiusNativeOmniboxEditorView {
    func descendants(_ view: NSView) -> [NSView] {
      view.subviews.flatMap { [$0] + descendants($0) }
    }
    return try XCTUnwrap(descendants(view).compactMap { $0 as? RadiusNativeOmniboxEditorView }.first)
  }

  private func request(_ id: String, split: Bool = false, value: String = "", tabId: Int = 1) -> RadiusNativeOmniboxShowRequest {
    .init(promptId: id, targetTabId: tabId, targetCellId: split ? "one" : nil,
      sourceNativeLayoutRevision: 0,
      anchorRect: .init(x: 0, y: 0, width: 720, height: 200), initialValue: value,
      suggestions: [
        .init(id: "terminal", title: "New Terminal", paletteAction: "new-terminal", type: "radius-action"),
        .init(id: "chat", title: "New Chat", paletteAction: "new-chat", type: "radius-action"),
      ])
  }

  func testOmniboxDismissesHoverCardsAndRejectsQueuedPreviewsUntilClosed() throws {
    for split in [false, true] {
      try withButton(split: split) { _, _, _, window, _, controller in
        let hover = try JSONDecoder().decode(RadiusNativeTabHoverCardRequest.self,
          from: Data(#"{"anchorRect":{"x":20,"y":80,"width":220,"height":32},"placement":"right","title":"Test page","url":"https://fixture.test"}"#.utf8))
        let update = try JSONDecoder().decode(RadiusNativeTabHoverCardUpdate.self,
          from: Data(#"{"title":"Late preview","url":"https://fixture.test"}"#.utf8))
        let editor = try editor(in: XCTUnwrap(window.contentView))
        for closeWithEscape in [false, true] {
          XCTAssertTrue(controller.showTabHoverCard(promptId: "hover", request: hover, eventHandler: { _ in }))
          let panel = try XCTUnwrap(window.childWindows?.first)
          XCTAssertFalse(controller.showOmnibox(request: request("stale", split: split, tabId: 999),
            inputHandler: { _ in }, resolveHandler: { _ in }))
          XCTAssertTrue(window.childWindows?.contains { $0 === panel } == true,
            "A rejected menu must not dismiss another surface")
          XCTAssertTrue(controller.showOmnibox(request: request("address", split: split, value: "https://fixture.test"),
            inputHandler: { _ in }, resolveHandler: { _ in }))
          XCTAssertTrue(editor.isSessionActive)
          XCTAssertFalse(panel.isVisible)
          XCTAssertFalse(window.childWindows?.contains { $0 === panel } == true)
          XCTAssertFalse(controller.showTabHoverCard(promptId: "queued", request: hover, eventHandler: { _ in }))
          XCTAssertFalse(controller.updateTabHoverCard(promptId: "hover", update: update))
          XCTAssertNil(controller.nativeHoverAnchor(for: 1))
          XCTAssertFalse(controller.hideOmnibox(promptId: "stale"))
          XCTAssertFalse(controller.showTabHoverCard(promptId: "queued", request: hover, eventHandler: { _ in }))
          if closeWithEscape {
            XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.cancelOperation(_:))))
          } else {
            XCTAssertTrue(controller.hideOmnibox(promptId: "address"))
          }
          XCTAssertFalse(editor.isSessionActive)
          XCTAssertTrue(controller.showTabHoverCard(promptId: "fresh", request: hover, eventHandler: { _ in }))
          XCTAssertTrue(controller.hideTabHoverCard(promptId: "fresh"))
        }
      }
    }
  }

  @discardableResult private func assertPaletteGlass(_ button: NSView, background: NSView,
    matches selectedTab: RadiusNativeTabRowView? = nil,
    file: StaticString = #filePath, line: UInt = #line
  ) throws -> RadiusNativeTabSelectionSurface {
    let surface = try XCTUnwrap(button.subviews.compactMap { $0 as? RadiusNativeTabSelectionSurface }.first,
      "New Tab retains its native glass surface", file: file, line: line)
    XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0, file: file, line: line)
    let glass = try XCTUnwrap(surface.glassView, file: file, line: line)
    XCTAssertFalse(glass.isHidden, file: file, line: line)
    XCTAssertNil(surface.debugFillColors, "Native glass replaces the painted gradient", file: file, line: line)
    if let selectedTab {
      let selection = try XCTUnwrap(selectedTab.selectionManagedExternally
        ? selectedTab.superview?.subviews.first { $0.identifier?.rawValue == "radius.tab.selection-glide.document" } as? RadiusNativeTabSelectionSurface
        : selectedTab.subviews.compactMap { $0 as? RadiusNativeTabSelectionSurface }.first)
      XCTAssertEqual(glass.cornerRadius, try XCTUnwrap(selection.glassView).cornerRadius, file: file, line: line)
    }
    XCTAssertNil(surface.hitTest(.init(x: 20, y: 17)), file: file, line: line)
    XCTAssertFalse(surface.isAccessibilityElement(), file: file, line: line)
    return surface
  }

  func testPaletteRetainsNativeGlassAndReusesItAcrossSessions() throws {
    for dark in [false, true] {
      try withButton(dark: dark) { button, background, selectedTab, _, _, controller in
        XCTAssertTrue(controller.showOmnibox(request: request("glass"), inputHandler: { _ in }, resolveHandler: { _ in }))
        button.layoutSubtreeIfNeeded()
        let surface = try assertPaletteGlass(button, background: background, matches: selectedTab)
        let glass = try XCTUnwrap(surface.glassView)
        XCTAssertEqual(surface.frame, button.bounds)
        for increaseContrast in [false, true] {
          surface.applyEnvironment(reduceTransparency: true, increaseContrast: increaseContrast)
          XCTAssertTrue(glass.isHidden)
          XCTAssertTrue(try XCTUnwrap(surface.debugFillColors).allSatisfy { $0.alpha == 1 })
        }
        XCTAssertTrue(controller.hideOmnibox(promptId: "glass"))
        XCTAssertTrue(glass.isHidden)
        XCTAssertNil(surface.debugFillColors)
        XCTAssertTrue(controller.showOmnibox(request: request("glass-again"), inputHandler: { _ in }, resolveHandler: { _ in }))
        XCTAssertTrue(try assertPaletteGlass(button, background: background, matches: selectedTab) === surface)
        XCTAssertTrue(surface.glassView === glass)
        XCTAssertTrue(glass.layer?.animationKeys()?.isEmpty ?? true)
      }
    }
  }

  func testLiveNewTabPaletteGlass() throws {
    let env = ProcessInfo.processInfo.environment
    guard let displayID = env["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init),
      let output = env["RADIUS_NEW_TAB_BUTTON_IMAGES"] else {
      throw XCTSkip("Requires an owned virtual display and output directory")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    try FileManager.default.createDirectory(atPath: output, withIntermediateDirectories: true)
    for dark in [false, true] {
      try withButton(dark: dark, screen: screen) { button, background, selectedTab, window, _, controller in
        XCTAssertTrue(screen.frame.contains(window.frame))
        window.orderFront(nil)
        XCTAssertTrue(controller.showOmnibox(request: request("live-glass"), inputHandler: { _ in }, resolveHandler: { _ in }))
        window.contentView?.layoutSubtreeIfNeeded()
        try assertPaletteGlass(button, background: background, matches: selectedTab)
        window.contentView?.displayIfNeeded(); CATransaction.flush()
        RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        let capture = Process()
        capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        capture.arguments = ["-x", "-o", "-l", String(window.windowNumber),
          URL(fileURLWithPath: output).appendingPathComponent("newtab-\(dark ? "dark" : "light").png").path]
        try capture.run(); capture.waitUntilExit()
        XCTAssertEqual(capture.terminationStatus, 0)
        XCTAssertTrue(controller.hideOmnibox(promptId: "live-glass"))
      }
    }
    XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
  }

  func testOpenPaletteFillSurvivesPointerExitTypingAndResizeThenEscapeClearsIt() throws {
    for dark in [false, true] {
      for split in [false, true] {
        try withButton(dark: dark, split: split) { button, background, selectedTab, window, _, controller in
          let editor = try editor(in: XCTUnwrap(window.contentView))
          let selectedPaint = selectedTab.subviews.map { $0.layer?.backgroundColor }
          let frame = button.frame
          var responses: [RadiusNativeOmniboxResponse] = []
          for index in 0..<3 {
            let id = "open-\(index)"
            XCTAssertTrue(controller.showOmnibox(request: request(id, split: split,
              value: index == 0 ? "" : "https://example.test/"),
              inputHandler: { _ in }, resolveHandler: { responses.append($0) }))
            try assertPaletteGlass(button, background: background, matches: selectedTab)
            button.mouseEntered(with: try hoverEvent(for: button))
            button.mouseExited(with: try hoverEvent(for: button, entered: false))
            try assertPaletteGlass(button, background: background, matches: selectedTab)
            XCTAssertTrue(controller.replaceOmniboxTextForTest(promptId: id, value: "typed search"))
            XCTAssertTrue(controller.updateOmnibox(.init(suggestions: [.init(id: "search", title: "Search result")])))
            try assertPaletteGlass(button, background: background, matches: selectedTab)
            XCTAssertTrue(controller.replaceOmniboxTextForTest(promptId: id, value: ""))
            window.setContentSize(.init(width: 1000 + index * 10, height: 600))
            window.contentView?.layoutSubtreeIfNeeded()
            try assertPaletteGlass(button, background: background, matches: selectedTab)
            XCTAssertEqual(button.frame, frame)
            XCTAssertEqual(selectedTab.subviews.map { $0.layer?.backgroundColor }, selectedPaint)
            XCTAssertFalse(controller.hideOmnibox(promptId: "stale"))
            try assertPaletteGlass(button, background: background, matches: selectedTab)
            if index == 0, let directory = ProcessInfo.processInfo.environment["RADIUS_NEW_TAB_BUTTON_IMAGES"] {
              try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
              let bitmap = try XCTUnwrap(button.bitmapImageRepForCachingDisplay(in: button.bounds))
              button.cacheDisplay(in: button.bounds, to: bitmap)
              try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to:
                URL(fileURLWithPath: directory).appendingPathComponent("\(dark ? "dark" : "light")-\(split ? "split" : "single")-palette.png"))
            }
            XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.cancelOperation(_:))))
            XCTAssertEqual(responses.count, index + 1)
            XCTAssertEqual(responses.last?.action, "dismiss")
            XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0)
          }
          XCTAssertFalse(controller.showOmnibox(request: request("wrong-target", split: split, tabId: 999),
            inputHandler: { _ in }, resolveHandler: { _ in XCTFail("Rejected show must not resolve") }))
          XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0)
        }
      }
    }
  }

  func testReplacementSubmitOutsideClickAndDetachReleaseThePaletteFill() throws {
    try withButton { button, background, _, window, _, controller in
      let editor = try editor(in: XCTUnwrap(window.contentView))
      var responses: [RadiusNativeOmniboxResponse] = []
      @MainActor func show(_ id: String) throws {
        XCTAssertTrue(controller.showOmnibox(request: request(id), inputHandler: { _ in },
          resolveHandler: { responses.append($0) }))
        try assertPaletteGlass(button, background: background)
      }
      try show("first")
      try show("replacement")
      XCTAssertEqual(responses.count, 1)
      XCTAssertFalse(controller.hideOmnibox(promptId: "first"))
      try assertPaletteGlass(button, background: background)
      editor.debugSubmit(commandHeld: true)
      XCTAssertEqual(responses.last?.action, "submit")
      XCTAssertEqual(responses.last?.selectedSuggestion?.id, "terminal")
      XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0)

      try show("click")
      func descendants(_ view: NSView) -> [NSView] {
        view.subviews.flatMap { [$0] + descendants($0) }
      }
      let chat = try XCTUnwrap(descendants(editor).first {
        $0.accessibilityIdentifier() == "radius.omnibar.suggestion.chat"
      })
      let click = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown,
        location: chat.convert(.init(x: 30, y: chat.bounds.midY), to: nil),
        modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber,
        context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
      chat.mouseDown(with: click)
      XCTAssertEqual(responses.last?.selectedSuggestion?.id, "chat")
      XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0)

      try show("outside")
      let event = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown,
        location: .init(x: 990, y: 5), modifierFlags: [], timestamp: 1,
        windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
      _ = editor.preparePointerEventForDispatch(event)
      XCTAssertFalse(editor.isSessionActive)
      XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0)

      try show("hide")
      let hoverWindow = try XCTUnwrap(window as? RadiusNativeHoverTestWindow)
      hoverWindow.simulatedPointer = button.convert(.init(x: button.bounds.midX, y: button.bounds.midY), to: nil)
      button.mouseEntered(with: try hoverEvent(for: button))
      XCTAssertTrue(controller.hideOmnibox(promptId: "hide"))
      XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0.5, "Dismissal retains only genuine hover")
      hoverWindow.simulatedPointer = .init(x: -100, y: -100)
      button.mouseExited(with: try hoverEvent(for: button, entered: false))
      XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0)
      try show("detach")
      controller.detach()
      XCTAssertFalse(editor.isSessionActive)
      XCTAssertEqual(background.layer?.backgroundColor?.alpha, 0)
    }
  }
}
