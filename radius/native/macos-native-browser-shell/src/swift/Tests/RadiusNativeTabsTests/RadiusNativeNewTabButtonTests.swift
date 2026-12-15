import AppKit
import XCTest
@testable import RadiusNativeTabs

/// Exercise the actual attached sidebar row without showing a window or
/// sending global input. Optional images contain only test-owned native views.
@MainActor
final class RadiusNativeNewTabButtonTests: XCTestCase {
  private func withSidebar(dark: Bool = false, split: Bool = false, screen: NSScreen? = nil,
    _ body: (RadiusNativeTabRowView, NSWindow, RadiusNativeBrowserShellController) throws -> Void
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
    XCTAssertEqual(views.filter { $0.accessibilityIdentifier() == "radius.native-shell.new-tab" }.count, 1)
    let selectedTab = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeTabRowView }.first {
      $0.item.kind == .tab && $0.item.active
    })
    try body(selectedTab, window, controller)
    if let screen { XCTAssertTrue(screen.frame.contains(window.frame)) }
    else { XCTAssertTrue(NSScreen.screens.allSatisfy { !$0.frame.intersects(window.frame) }) }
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
      try withSidebar(split: split) { _, window, controller in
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
      try withSidebar(dark: dark, screen: screen) { selectedTab, window, controller in
        XCTAssertTrue(screen.frame.contains(window.frame))
        window.orderFront(nil)
        XCTAssertTrue(controller.showOmnibox(request: request("live-glass"), inputHandler: { _ in }, resolveHandler: { _ in }))
        window.contentView?.layoutSubtreeIfNeeded()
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
        try withSidebar(dark: dark, split: split) { selectedTab, window, controller in
          let editor = try editor(in: XCTUnwrap(window.contentView))
          let selectedPaint = selectedTab.subviews.map { $0.layer?.backgroundColor }
          var responses: [RadiusNativeOmniboxResponse] = []
          for index in 0..<3 {
            let id = "open-\(index)"
            XCTAssertTrue(controller.showOmnibox(request: request(id, split: split,
              value: index == 0 ? "" : "https://example.test/"),
              inputHandler: { _ in }, resolveHandler: { responses.append($0) }))
            XCTAssertTrue(controller.replaceOmniboxTextForTest(promptId: id, value: "typed search"))
            XCTAssertTrue(controller.updateOmnibox(.init(suggestions: [.init(id: "search", title: "Search result")])))
            XCTAssertTrue(controller.replaceOmniboxTextForTest(promptId: id, value: ""))
            window.setContentSize(.init(width: 1000 + index * 10, height: 600))
            window.contentView?.layoutSubtreeIfNeeded()
            XCTAssertEqual(selectedTab.subviews.map { $0.layer?.backgroundColor }, selectedPaint)
            XCTAssertFalse(controller.hideOmnibox(promptId: "stale"))
            XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.cancelOperation(_:))))
            XCTAssertEqual(responses.count, index + 1)
            XCTAssertEqual(responses.last?.action, "dismiss")
          }
          XCTAssertFalse(controller.showOmnibox(request: request("wrong-target", split: split, tabId: 999),
            inputHandler: { _ in }, resolveHandler: { _ in XCTFail("Rejected show must not resolve") }))
        }
      }
    }
  }

  func testReplacementSubmitOutsideClickAndDetachReleaseThePaletteFill() throws {
    try withSidebar { _, window, controller in
      let editor = try editor(in: XCTUnwrap(window.contentView))
      var responses: [RadiusNativeOmniboxResponse] = []
      @MainActor func show(_ id: String) throws {
        XCTAssertTrue(controller.showOmnibox(request: request(id), inputHandler: { _ in },
          resolveHandler: { responses.append($0) }))
      }
      try show("first")
      try show("replacement")
      XCTAssertEqual(responses.count, 1)
      XCTAssertFalse(controller.hideOmnibox(promptId: "first"))
      editor.debugSubmit(commandHeld: true)
      XCTAssertEqual(responses.last?.action, "submit")
      XCTAssertEqual(responses.last?.selectedSuggestion?.id, "terminal")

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

      try show("outside")
      let event = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown,
        location: .init(x: 990, y: 5), modifierFlags: [], timestamp: 1,
        windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
      _ = editor.preparePointerEventForDispatch(event)
      XCTAssertFalse(editor.isSessionActive)

      try show("hide")
      XCTAssertTrue(controller.hideOmnibox(promptId: "hide"))
      try show("detach")
      controller.detach()
      XCTAssertFalse(editor.isSessionActive)
    }
  }
}
