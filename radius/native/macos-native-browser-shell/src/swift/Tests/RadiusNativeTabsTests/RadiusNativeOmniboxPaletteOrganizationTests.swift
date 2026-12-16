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
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.cancelOperation(_:))))
    XCTAssertEqual(editor.debugSuggestionCount, 1)
    editor.debugReplaceText("studio")
    XCTAssertEqual(editor.debugSuggestionCount, 2)
    editor.debugMoveSelection(by: 1)
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
    XCTAssertEqual(responses.first?.selectedSuggestion?.id, "notes")
  }

  func testStandaloneWebSearchOpensAtTheWindowCenter() throws {
    let bounds = CGRect(x: 0, y: 0, width: 1000, height: 800)
    let request = RadiusNativeOmniboxChromeGeometry.nativePresentationRequest(
      from: .init(promptId: "search", anchorRect: .init(bounds), initialValue: "",
        windowCommandPalette: true, initialActionsMode: false),
      omniboxSurfaceFrame: .zero, accentColor: "#ffffff", dark: false, centeredIn: bounds)
    let layout = try XCTUnwrap(RadiusNativeOmniboxPanelLayout(anchor: request.anchorRect.cgRect,
      suggestionCount: 0, emptyInput: true, parentIsFlipped: true, commandPalette: true, compactCommands: true))
    XCTAssertEqual(layout.cardInParent.midX, bounds.midX)
    XCTAssertEqual(layout.cardInParent.midY, bounds.midY)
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
    XCTAssertEqual(commandRowFrame.width, 320)
    let width = editor.frame.width
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
    XCTAssertTrue(responses.isEmpty)
    XCTAssertFalse(editor.debugActionsMode)
    XCTAssertEqual(editor.frame.width, width)
    editor.layoutSubtreeIfNeeded()
    XCTAssertEqual(editor.debugFrameHeight, RadiusNativeOmniboxPanelLayout.compactInputHeight)
    let webBadge = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier() == "radius.omnibar.actions-badge" })
    XCTAssertFalse(webBadge.isHidden)
    XCTAssertEqual(webBadge.accessibilityLabel(), "Search the Web mode")
    let footer = try XCTUnwrap(descendants(editor).first { $0 is RadiusNativeOmniboxFooterView })
    XCTAssertTrue(footer.isHidden)
    XCTAssertEqual(editor.debugSuggestionCount, 0)
    let commands = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier() == "radius.omnibar.footer.actions" } as? NSButton)
    XCTAssertTrue(commands.isHidden)
    editor.debugReplaceText("example")
    XCTAssertTrue(editor.update(.init(suggestions: [.init(id: "example", title: "Example", url: "https://example.com", type: "history-url")])))
    let resultRowFrame = try firstRow().frame
    XCTAssertTrue(footer.isHidden)
    XCTAssertEqual(editor.debugFrameHeight, 38 + 28 + 4)
    XCTAssertEqual(resultRowFrame.height, commandRowFrame.height)
    XCTAssertEqual(resultRowFrame.minY, commandRowFrame.minY)
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.cancelOperation(_:))))
    XCTAssertTrue(editor.debugActionsMode)
    editor.debugReplaceText("https://example.com")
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
