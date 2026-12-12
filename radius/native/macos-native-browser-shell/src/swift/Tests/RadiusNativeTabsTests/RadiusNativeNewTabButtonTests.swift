import AppKit
import XCTest
@testable import RadiusNativeTabs

/// The palette remains available without a New Tab row in the sidebar.
@MainActor
final class RadiusNativeNewTabButtonTests: XCTestCase {
  private func withSidebar(dark: Bool = false, split: Bool = false,
    _ body: (RadiusNativeTabRowView, NSWindow, RadiusNativeBrowserShellController) throws -> Void
  ) throws {
    let window = RadiusNativeHoverTestWindow(contentRect: .init(x: -12000, y: -12000, width: 1000, height: 600),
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
    let selectedTab = try XCTUnwrap(descendants(canvas).compactMap { $0 as? RadiusNativeTabRowView }.first {
      $0.item.kind == .tab && $0.item.active
    })
    try body(selectedTab, window, controller)
    XCTAssertFalse(actions.contains("new-tab"))
    XCTAssertTrue(NSScreen.screens.allSatisfy { !$0.frame.intersects(window.frame) })
  }

  private func assertFlatSelection(_ row: RadiusNativeTabRowView, file: StaticString = #filePath,
    line: UInt = #line) throws {
    let document = try XCTUnwrap(row.enclosingScrollView?.documentView, file: file, line: line)
    XCTAssertFalse(document.subviews.contains { $0.accessibilityIdentifier() == "radius.native-shell.new-tab" },
      file: file, line: line)
    XCTAssertTrue(row.isAccessibilitySelected(), file: file, line: line)
    XCTAssertFalse(row.selectionManagedExternally, file: file, line: line)
    XCTAssertNotNil(row.debugBackgroundFillColors, file: file, line: line)
  }

  func testNewTabActionIsAbsentFromTheAttachedSidebar() throws {
    for dark in [false, true] {
      for split in [false, true] {
        try withSidebar(dark: dark, split: split) { row, _, _ in
          try assertFlatSelection(row)
        }
      }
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

  func testTypingResizingAndDismissingThePaletteKeepTheRowSelected() throws {
    for dark in [false, true] {
      for split in [false, true] {
        try withSidebar(dark: dark, split: split) { selectedTab, window, controller in
          let editor = try editor(in: XCTUnwrap(window.contentView))
          let selectedPaint = selectedTab.subviews.map { $0.layer?.backgroundColor }
          let frame = selectedTab.frame
          var responses: [RadiusNativeOmniboxResponse] = []
          for index in 0..<3 {
            let id = "open-\(index)"
            XCTAssertTrue(controller.showOmnibox(request: request(id, split: split,
              value: index == 0 ? "" : "https://example.test/"),
              inputHandler: { _ in }, resolveHandler: { responses.append($0) }))
            try assertFlatSelection(selectedTab)
            XCTAssertTrue(controller.replaceOmniboxTextForTest(promptId: id, value: "typed search"))
            XCTAssertTrue(controller.updateOmnibox(.init(suggestions: [.init(id: "search", title: "Search result")])))
            try assertFlatSelection(selectedTab)
            XCTAssertTrue(controller.replaceOmniboxTextForTest(promptId: id, value: ""))
            window.setContentSize(.init(width: 1000 + index * 10, height: 600))
            window.contentView?.layoutSubtreeIfNeeded()
            try assertFlatSelection(selectedTab)
            XCTAssertEqual(selectedTab.frame, frame)
            XCTAssertEqual(selectedTab.subviews.map { $0.layer?.backgroundColor }, selectedPaint)
            XCTAssertFalse(controller.hideOmnibox(promptId: "stale"))
            try assertFlatSelection(selectedTab)
            XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.cancelOperation(_:))))
            XCTAssertEqual(responses.count, index + 1)
            XCTAssertEqual(responses.last?.action, "dismiss")
            XCTAssertFalse(editor.isSessionActive)
          }
          XCTAssertFalse(controller.showOmnibox(request: request("wrong-target", split: split, tabId: 999),
            inputHandler: { _ in }, resolveHandler: { _ in XCTFail("Rejected show must not resolve") }))
          XCTAssertFalse(editor.isSessionActive)
        }
      }
    }
  }

  func testPaletteReplacementSubmitOutsideClickAndDetachEndTheSession() throws {
    try withSidebar { selectedTab, window, controller in
      let editor = try editor(in: XCTUnwrap(window.contentView))
      var responses: [RadiusNativeOmniboxResponse] = []
      @MainActor func show(_ id: String) throws {
        XCTAssertTrue(controller.showOmnibox(request: request(id), inputHandler: { _ in },
          resolveHandler: { responses.append($0) }))
        try assertFlatSelection(selectedTab)
      }
      try show("first")
      try show("replacement")
      XCTAssertEqual(responses.count, 1)
      XCTAssertFalse(controller.hideOmnibox(promptId: "first"))
      try assertFlatSelection(selectedTab)
      editor.debugSubmit(commandHeld: true)
      XCTAssertEqual(responses.last?.action, "submit")
      XCTAssertEqual(responses.last?.selectedSuggestion?.id, "terminal")
      XCTAssertFalse(editor.isSessionActive)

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
      XCTAssertFalse(editor.isSessionActive)

      try show("outside")
      let event = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown,
        location: .init(x: 990, y: 5), modifierFlags: [], timestamp: 1,
        windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
      _ = editor.preparePointerEventForDispatch(event)
      XCTAssertFalse(editor.isSessionActive)

      try show("hide")
      XCTAssertTrue(controller.hideOmnibox(promptId: "hide"))
      XCTAssertFalse(editor.isSessionActive)
      try assertFlatSelection(selectedTab)
      try show("detach")
      controller.detach()
      XCTAssertFalse(editor.isSessionActive)
    }
  }
}
