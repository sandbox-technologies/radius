import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeOmniboxPaletteOrganizationTests: XCTestCase {
  private let defaults: [RadiusNativeOmniboxSuggestion] = [
    .init(id: "terminal", title: "New Terminal", paletteAction: "new-terminal", type: "radius-action", affordance: "Hold ⌘ to split"),
    .init(id: "chat", title: "New Chat", paletteAction: "new-chat", type: "radius-action", affordance: "Hold ⌘ to split"),
    .init(id: "contact", title: "Contact the team", paletteAction: "contact-team", type: "radius-action")
  ]
  private func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }

  func testHeadingsKeepProviderOrderAndAreNotSelectableRows() {
    let headings = RadiusNativeOmniboxPaletteOrganization.headings(defaults)
    XCTAssertEqual(headings, ["Suggested Actions", nil, nil])
    let layout = RadiusNativeOmniboxTabSearchLayout(suggestions: defaults, width: 704, sectionTitles: headings)
    XCTAssertEqual(layout.rows.count, defaults.count)
    XCTAssertEqual(layout.rows[1].minY - layout.rows[0].minY, 38)
    XCTAssertEqual(layout.rows[2].minY - layout.rows[1].minY, 38)
    XCTAssertEqual(layout.headings.compactMap { $0 }.count, 1)
    let mixed = defaults + [.init(id: "site", title: "Example", url: "https://example.test", type: "history-url")]
    XCTAssertEqual(RadiusNativeOmniboxPaletteOrganization.headings(mixed), ["Suggested Actions", nil, nil, "Suggested Sites"])
  }

  func testWindowPaletteSearchesNamesAndRestoresTheCommandHierarchy() throws {
    let editor = RadiusNativeOmniboxEditorView(frame: .zero)
    editor.commandPalette = true
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 800, height: 640),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView?.addSubview(editor)
    defer { editor.dismissActiveSession(); window.close() }
    let actions: [RadiusNativeOmniboxSuggestion] = [
      .init(id: "change", title: "Change Space…", type: "radius-command", actionId: "palette.change-space",
        subaction: .init(id: "palette.change-space", label: "Change Space")),
      .init(id: "work", title: "Studio", type: "radius-command", actionId: "palette.space:work", sectionTitle: "Spaces"),
      .init(id: "notes", title: "Studio notes", type: "radius-command", actionId: "palette.tab:11", sectionTitle: "Tabs"),
    ]
    var responses: [RadiusNativeOmniboxResponse] = []
    XCTAssertTrue(editor.show(request: .init(promptId: "window", anchorRect: .init(x: 40, y: 40, width: 720, height: 500),
      initialValue: "", actions: actions, windowCommandPalette: true, initialActionsMode: true),
      onInput: { _ in }, onResolve: { responses.append($0) }))
    editor.layoutSubtreeIfNeeded()
    let views = descendants(editor)
    XCTAssertTrue(try XCTUnwrap(views.first { $0.accessibilityIdentifier() == "radius.omnibar.search-icon" }).isHidden)
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
    editor.layoutSubtreeIfNeeded()
    let badge = try XCTUnwrap(views.first { $0.accessibilityIdentifier() == "radius.omnibar.actions-badge" })
    let input = try XCTUnwrap(views.first { $0.accessibilityIdentifier() == "radius.omnibar.input" })
    XCTAssertFalse(badge.isHidden)
    XCTAssertEqual(badge.frame.height, 18)
    XCTAssertEqual(input.frame.minX - badge.frame.maxX, 5)
    XCTAssertEqual(input.frame.midY, badge.frame.midY, accuracy: 0.5)
    try XCTUnwrap(badge as? NSButton).performClick(nil)
    XCTAssertTrue(editor.debugTextFieldIsFirstResponder)
    XCTAssertEqual(editor.debugSuggestionCount, 1)
    editor.debugReplaceText("studio")
    XCTAssertEqual(editor.debugSuggestionCount, 2)
    editor.debugMoveSelection(by: 1)
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
    XCTAssertEqual(responses.first?.selectedSuggestion?.id, "notes")
  }

  func testCommandAccessoriesShareATrailingEdgeAndSelectionTracksTheSpaceAccent() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 800, height: 640),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let editor = RadiusNativeOmniboxEditorView(frame: .zero)
    editor.commandPalette = true
    window.contentView?.addSubview(editor)
    defer { editor.dismissActiveSession(); window.close() }
    let anchor = RadiusNativeBrowserGeometryRect(x: 20, y: 20, width: 600, height: 400)
    let actions = ["›", "⌘T", "⇧⌘A"].enumerated().map { index, hint in
      RadiusNativeOmniboxSuggestion(id: "row-\(index)", title: "Command \(index)", type: "radius-command",
        affordance: hint, actionId: "command.\(index)")
    }
    XCTAssertTrue(editor.show(request: .init(promptId: "accessories", anchorRect: anchor, initialValue: "",
      accentColor: "#BB4422", actions: actions, windowCommandPalette: true, initialActionsMode: true),
      onInput: { _ in }, onResolve: { _ in }))
    editor.debugMoveSelection(by: 1)
    editor.layoutSubtreeIfNeeded()
    let views = descendants(editor)
    let labels = views.compactMap { $0 as? RadiusNativeOmniboxShortcutLabel }.filter { !$0.isHidden }
    XCTAssertEqual(labels.count, 3)
    for label in labels {
      XCTAssertEqual(label.alignment, .right)
      let layout = try XCTUnwrap(label.visibleLayout(in: label.bounds))
      let origin = layout.baseline(in: label.bounds, scale: 2, rightAligned: true)
      XCTAssertEqual(label.frame.minX + origin.x + layout.ink.maxX,
        try XCTUnwrap(label.superview).bounds.width - 12, accuracy: 0.25)
    }
    let highlight = try XCTUnwrap(views.first { $0 is RadiusNativeOmniboxSelectionHighlight })
    func selectedColor() throws -> NSColor {
      let color = try XCTUnwrap(highlight.layer?.backgroundColor)
      return try XCTUnwrap(NSColor(cgColor: color)?.usingColorSpace(.sRGB))
    }
    let red = try selectedColor()
    XCTAssertGreaterThan(red.redComponent, red.greenComponent)
    XCTAssertTrue(editor.reanchor(anchorRect: anchor, accentColor: "#229955", appearance: "dark"))
    editor.layoutSubtreeIfNeeded()
    let green = try selectedColor()
    XCTAssertGreaterThan(green.greenComponent, green.redComponent)
  }

  func testStandaloneWebSearchSharesTheCommandPaletteAnchor() {
    for height in [240, 800, 1200] {
      let bounds = CGRect(x: 0, y: 0, width: 1000, height: height)
      func anchor(commands: Bool) -> CGRect {
        RadiusNativeOmniboxChromeGeometry.nativePresentationRequest(
          from: .init(promptId: "palette", anchorRect: .init(bounds), initialValue: "",
            windowCommandPalette: true, initialActionsMode: commands),
          omniboxSurfaceFrame: .zero, accentColor: "#ffffff", dark: false, centeredIn: bounds).anchorRect.cgRect
      }
      XCTAssertEqual(anchor(commands: false), anchor(commands: true))
    }
  }

  func testUnmatchedCommandQueriesUseWebSuggestionsAndCanBeShortenedBackToCommands() throws {
    let commands: [RadiusNativeOmniboxSuggestion] = [
      .init(id: "close", title: "Close Tab", type: "radius-command", actionId: "tabs.close"),
      .init(id: "web", title: "Search the Web…", type: "radius-command", actionId: "palette.search-web")
    ]
    var session = RadiusNativeOmniboxSession(request: .init(promptId: "switch", anchorRect: .init(.zero),
      initialValue: "", actions: commands, windowCommandPalette: true, initialActionsMode: true))
    _ = session.edit(displayValue: "close")
    XCTAssertTrue(session.isActionsMode)
    let event = session.edit(displayValue: "close encounters")
    XCTAssertFalse(event.scopeActive)
    XCTAssertEqual(event.value, "close encounters")
    XCTAssertEqual(session.submitResponse()?.value, event.value)
    XCTAssertTrue(session.apply(.init(suggestions: [])))
    XCTAssertEqual(session.selectedSuggestion?.fillIntoEdit, event.value)
    let history = RadiusNativeOmniboxSuggestion(id: "visited", title: "Film", url: "https://example.org/film",
      type: "history-url", deletable: true)
    let related = RadiusNativeOmniboxSuggestion(id: "related", title: "Film review", type: "search")
    XCTAssertTrue(session.apply(.init(suggestions: [history, related])))
    XCTAssertEqual(session.submitResponse()?.value, history.url)
    for query in ["close encounters r", "close encounters re"] {
      _ = session.edit(displayValue: query)
      XCTAssertEqual(session.suggestions, [history, related])
      XCTAssertTrue(session.apply(.init(suggestions: [], done: false)))
      XCTAssertEqual(session.suggestions, [history, related])
      XCTAssertNil(session.submitResponse()?.selectedSuggestion)
      XCTAssertEqual(session.submitResponse()?.value, query)
    }
    _ = session.edit(displayValue: "close")
    XCTAssertTrue(session.isActionsMode)
    XCTAssertEqual(session.selectedSuggestion?.id, "close")
    XCTAssertFalse(session.apply(.init(suggestions: [history])))
  }

  func testReturningFromWebSearchRestoresTheCommandFilter() {
    let web = RadiusNativeOmniboxSuggestion(id: "web", title: "Search the Web…", type: "radius-command", actionId: "palette.search-web")
    var session = RadiusNativeOmniboxSession(request: .init(promptId: "search", anchorRect: .init(.zero),
      initialValue: "", actions: [web], windowCommandPalette: true, initialActionsMode: false))
    _ = session.edit(displayValue: "weather")
    _ = session.returnToCommandPalette()
    XCTAssertTrue(session.isActionsMode)
    XCTAssertEqual(session.displayValue, "")
    _ = session.edit(displayValue: "web")
    _ = session.enterWebSearch()
    XCTAssertEqual(session.displayValue, "")
    _ = session.edit(displayValue: "news")
    _ = session.returnToCommandPalette()
    XCTAssertEqual(session.displayValue, "web")
    XCTAssertEqual(session.selectedSuggestion?.id, web.id)
  }

  func testHeaderSelectsTheFullDocumentAddress() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 800, height: 640),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let editor = RadiusNativeOmniboxEditorView(frame: .zero)
    editor.commandPalette = true
    window.contentView?.addSubview(editor)
    defer { editor.dismissActiveSession(); window.close() }
    let address = "https://example.test/full?q=hello%20world#part"
    XCTAssertTrue(editor.show(request: .init(promptId: "address", headerSearch: true,
      anchorRect: .init(x: 0, y: 0, width: 400, height: 500), initialValue: address, selectInitialText: true),
      onInput: { _ in }, onResolve: { _ in }))
    let field = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier() == "radius.omnibar.input" } as? NSTextField)
    XCTAssertEqual(field.stringValue, address)
    XCTAssertEqual(field.currentEditor()?.selectedRange, NSRange(location: 0, length: address.utf16.count))
  }

  func testKeybindingFooterOpensASeparateConfirmationWithoutRunningTheCommand() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 800, height: 640),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let editor = RadiusNativeOmniboxEditorView(frame: .zero)
    editor.commandPalette = true
    window.contentView?.addSubview(editor)
    defer { editor.dismissActiveSession(); window.close() }
    var inputs: [RadiusNativeOmniboxInputEvent] = []
    var responses: [RadiusNativeOmniboxResponse] = []
    let action = RadiusNativeOmniboxSuggestion(id: "chat", title: "New Chat", type: "radius-command",
      affordance: "⌘T", actionId: "tabs.new", canChangeKeybinding: true)
    XCTAssertTrue(editor.show(request: .init(promptId: "binding", anchorRect: .init(x: 0, y: 0, width: 720, height: 500),
      initialValue: "", actions: [action], windowCommandPalette: true, initialActionsMode: true),
      onInput: { inputs.append($0) }, onResolve: { responses.append($0) }))
    editor.layoutSubtreeIfNeeded()
    let change = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier() == "radius.omnibar.footer.actions" } as? NSButton)
    XCTAssertFalse(change.isHiddenOrHasHiddenAncestor)
    XCTAssertEqual(change.title, "Change Keybinding")
    if let path = ProcessInfo.processInfo.environment["RADIUS_KEYBINDING_PREVIEW"] {
      let bitmap = try XCTUnwrap(editor.bitmapImageRepForCachingDisplay(in: editor.bounds))
      editor.cacheDisplay(in: editor.bounds, to: bitmap)
      try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: URL(fileURLWithPath: path))
    }
    editor.debugSubmit(commandHeld: true)
    XCTAssertEqual(inputs.last?.subaction?.path, ["keybinding:tabs.new"])
    XCTAssertTrue(responses.isEmpty)
    XCTAssertTrue(change.isHiddenOrHasHiddenAncestor)
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.cancelOperation(_:))))
    change.performClick(nil)
    XCTAssertEqual(inputs.last?.subaction?.path, ["keybinding:tabs.new"])
    XCTAssertTrue(responses.isEmpty)
  }

  func testWebSearchStaysInTheWindowPalette() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 800, height: 640),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let editor = RadiusNativeOmniboxEditorView(frame: .zero)
    editor.commandPalette = true
    window.contentView?.addSubview(editor)
    defer { editor.dismissActiveSession(); window.close() }
    var responses: [RadiusNativeOmniboxResponse] = []
    let search = RadiusNativeOmniboxSuggestion(id: "web", title: "Search the Web…", type: "radius-command", actionId: "palette.search-web")
    XCTAssertTrue(editor.show(request: .init(promptId: "window", anchorRect: .init(x: 0, y: 0, width: 720, height: 500),
      initialValue: "", actions: [search], windowCommandPalette: true, initialActionsMode: true),
      onInput: { _ in }, onResolve: { responses.append($0) }))
    func firstRow() throws -> NSView {
      editor.layoutSubtreeIfNeeded()
      return try XCTUnwrap(descendants(editor).first { !$0.isHidden && $0.accessibilityIdentifier().hasPrefix("radius.omnibar.suggestion.") })
    }
    let commandRowFrame = try firstRow().frame
    let anchorY = editor.frame.minY
    let searchBar = RadiusNativeSplitTitleHeaderGeometry.layout(in: window.contentLayoutRect, showsSite: true).search
    XCTAssertEqual(commandRowFrame.width + 2 * RadiusNativeOmniboxPanelLayout.compactInset, searchBar.width)
    let width = editor.frame.width
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
    XCTAssertTrue(responses.isEmpty)
    XCTAssertFalse(editor.debugActionsMode)
    XCTAssertEqual(editor.frame.width, width)
    XCTAssertEqual(editor.frame.minY, anchorY)
    editor.layoutSubtreeIfNeeded()
    XCTAssertEqual(editor.debugFrameHeight, RadiusNativeOmniboxPanelLayout.compactInputHeight)
    let webBadge = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier() == "radius.omnibar.actions-badge" })
    let input = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier() == "radius.omnibar.input" })
    let glass = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier() == "radius.omnibar.glass" })
    let emptyField = input.frame
    let emptyBadge = webBadge.frame
    let emptyGlassHidden = glass.isHidden
    XCTAssertFalse(webBadge.isHidden)
    XCTAssertEqual(webBadge.accessibilityRole(), .button)
    XCTAssertIdentical(webBadge.hitTest(NSPoint(x: webBadge.frame.midX, y: webBadge.frame.midY)), webBadge)
    let footer = try XCTUnwrap(descendants(editor).first { $0 is RadiusNativeOmniboxFooterView })
    XCTAssertTrue(footer.isHidden)
    XCTAssertEqual(editor.debugSuggestionCount, 0)
    let commands = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier() == "radius.omnibar.footer.actions" } as? NSButton)
    XCTAssertTrue(commands.isHidden)
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.deleteBackward(_:))))
    XCTAssertTrue(editor.debugActionsMode)
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
    editor.debugReplaceText("example")
    XCTAssertFalse(editor.debugPerformCommand(#selector(NSResponder.deleteBackward(_:))))
    XCTAssertFalse(editor.debugActionsMode)
    XCTAssertTrue(editor.update(.init(suggestions: [.init(id: "example", title: "Example", url: "https://example.com", type: "history-url")])))
    let resultRowFrame = try firstRow().frame
    XCTAssertEqual(input.frame, emptyField)
    XCTAssertEqual(webBadge.frame, emptyBadge)
    XCTAssertEqual(glass.isHidden, emptyGlassHidden)
    XCTAssertTrue(footer.isHidden)
    XCTAssertEqual(editor.frame.minY, anchorY)
    XCTAssertEqual(editor.debugFrameHeight, RadiusNativeOmniboxPanelLayout.compactInputHeight + RadiusNativeOmniboxPanelLayout.headerRowHeight + RadiusNativeOmniboxPanelLayout.compactInset)
    let row = try firstRow()
    XCTAssertTrue(row.subviews.contains { $0 is NSImageView && !$0.isHidden })
    XCTAssertEqual(resultRowFrame.height, commandRowFrame.height)
    XCTAssertEqual(resultRowFrame.minY, commandRowFrame.minY)
    let resultLabel = row.accessibilityLabel()
    let highlight = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier() == "radius.omnibar.selection-highlight" })
    for query in ["example s", "example se"] {
      editor.debugReplaceText(query)
      let pendingRow = try firstRow()
      XCTAssertEqual(pendingRow.accessibilityLabel(), resultLabel)
      XCTAssertEqual(pendingRow.frame, resultRowFrame)
      XCTAssertFalse(highlight.isHidden)
    }
    try XCTUnwrap(webBadge as? NSButton).performClick(nil)
    XCTAssertTrue(responses.isEmpty)
    XCTAssertTrue(editor.debugTextFieldIsFirstResponder)
    XCTAssertTrue(editor.debugActionsMode)
    editor.debugReplaceText("https://example.com")
    editor.layoutSubtreeIfNeeded()
    XCTAssertTrue(webBadge.isHidden)
    let lens = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier() == "radius.omnibar.search-icon" })
    XCTAssertTrue(lens.isHidden)
    XCTAssertFalse(editor.debugActionsMode)
    XCTAssertEqual(editor.debugSuggestionCount, 1)
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
    XCTAssertEqual(responses.first?.value, "https://example.com")
  }

  func testFooterUsesTheExistingModeAndSubmitHandlers() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 800, height: 600),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let editor = RadiusNativeOmniboxEditorView(frame: .zero)
    editor.commandPalette = true
    window.contentView?.addSubview(editor)
    var responses: [RadiusNativeOmniboxResponse] = []
    var inputs: [RadiusNativeOmniboxInputEvent] = []
    XCTAssertTrue(editor.show(request: .init(promptId: "footer", anchorRect: .init(x: 40, y: 40, width: 720, height: 456),
      initialValue: "", suggestions: defaults, actions: [.init(id: "close", title: "Close tab", type: "radius-command", actionId: "tabs.close")],
      actionsTabEnabled: true), onInput: { inputs.append($0) }, onResolve: { responses.append($0) }))
    editor.layoutSubtreeIfNeeded()
    let toggle = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier() == "radius.omnibar.footer.actions" } as? NSButton)
    let submit = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier() == "radius.omnibar.footer.submit" } as? NSButton)
    XCTAssertFalse(toggle.isHidden)
    toggle.performClick(nil)
    XCTAssertEqual(inputs.last?.scope?.label, "Actions")
    XCTAssertTrue(responses.isEmpty)
    toggle.performClick(nil)
    XCTAssertEqual(editor.debugSuggestionCount, 3)
    editor.debugReplaceText("example")
    XCTAssertFalse(toggle.isHidden, "Actions remain available while searching")
    toggle.performClick(nil)
    XCTAssertEqual(inputs.last?.scope?.label, "Actions")
    toggle.performClick(nil)
    XCTAssertEqual(inputs.last?.value, "example", "Returning from Actions restores the query")
    editor.debugReplaceText("")
    editor.debugMoveSelection(by: 2)
    XCTAssertEqual(editor.debugSelectedIndex, 2, "Headings must not consume arrow-key steps")
    submit.performClick(nil)
    XCTAssertEqual(responses.count, 1)
    XCTAssertEqual(responses.first?.selectedSuggestion?.id, "contact")
    XCTAssertFalse(window.isVisible)
  }

  private final class Canvas: NSView {
    override var isFlipped: Bool { true }
    override func draw(_ rect: NSRect) {
      NSColor(calibratedWhite: 0.88, alpha: 1).setFill(); bounds.fill()
      NSColor.systemTeal.withAlphaComponent(0.18).setFill()
      CGRect(x: 0, y: 0, width: 270, height: bounds.height).fill()
      NSColor.systemPurple.withAlphaComponent(0.12).setFill()
      CGRect(x: 640, y: 0, width: 280, height: bounds.height).fill()
    }
  }

  func testLiveGlassPaletteInLightDarkAndNarrowLayouts() throws {
    let env = ProcessInfo.processInfo.environment
    guard let displayID = env["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init),
      let output = env["RADIUS_PALETTE_GLASS_IMAGES"] else { throw XCTSkip("Requires an owned display and output directory") }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    try FileManager.default.createDirectory(atPath: output, withIntermediateDirectories: true)
    for dark in [false, true] { for width in [360.0, 720.0] {
      let window = NSWindow(contentRect: .init(x: screen.frame.minX + 50, y: screen.frame.minY + 50,
        width: 880, height: 560), styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let canvas = Canvas(frame: .init(x: 0, y: 0, width: 880, height: 560))
      window.contentView = canvas
      window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
      let editor = RadiusNativeOmniboxEditorView(frame: .zero)
      editor.commandPalette = true
      canvas.addSubview(editor)
      XCTAssertTrue(screen.frame.contains(window.frame))
      window.orderFront(nil)
      XCTAssertTrue(editor.show(request: .init(promptId: "live-palette", targetTabId: 1,
        anchorRect: .init(x: 60, y: 50, width: width, height: 456), initialValue: "",
        accentColor: "#ebc3ef", appearance: dark ? "dark" : "light", suggestions: defaults,
        actions: [.init(id: "close", title: "Close Tab", type: "radius-command", actionId: "tabs.close"),
          .init(id: "files", title: "Search Files", type: "radius-command", actionId: "files.workspace")],
        actionsTabEnabled: true), onInput: { _ in }, onResolve: { _ in }))
      XCTAssertTrue(editor.update(.init(suggestions: defaults + [
        .init(id: "site-1", title: "Apple", url: "https://www.apple.com", type: "history-url"),
        .init(id: "site-2", title: "Wikipedia", url: "https://www.wikipedia.org", type: "history-url")
      ])))
      for mode in ["default", "actions"] {
        if mode == "actions" {
          XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertTab(_:))))
          editor.debugMoveSelection(by: 1)
        }
        canvas.layoutSubtreeIfNeeded()
        descendants(editor).compactMap { $0 as? RadiusNativeOmniboxPanelPaintView }.first?.settle()
        canvas.displayIfNeeded(); CATransaction.flush()
        RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        let footer = try XCTUnwrap(descendants(editor).first { $0 is RadiusNativeOmniboxFooterView })
        for row in descendants(editor).filter({ $0.accessibilityIdentifier().hasPrefix("radius.omnibar.suggestion.") && !$0.isHidden }) {
          XCTAssertLessThanOrEqual(row.convert(row.bounds, to: canvas).maxY, footer.convert(footer.bounds, to: canvas).minY)
        }
        let capture = Process()
        capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        capture.arguments = ["-x", "-o", "-l", String(window.windowNumber),
          URL(fileURLWithPath: output).appendingPathComponent("\(mode)-\(dark ? "dark" : "light")-\(Int(width)).png").path]
        try capture.run(); capture.waitUntilExit()
        XCTAssertEqual(capture.terminationStatus, 0)
      }
      editor.dismissActiveSession()
    } }
    XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
  }
}
