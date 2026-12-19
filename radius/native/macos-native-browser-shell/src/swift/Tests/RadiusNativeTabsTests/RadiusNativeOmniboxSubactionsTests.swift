import AppKit
import XCTest
@testable import RadiusNativeTabs

private let picker = RadiusNativeOmniboxSuggestion(id: "files", title: "Open File Picker", type: "radius-command",
  actionId: "files.picker", subaction: .init(id: "files", label: "Files", placeholder: "Choose project…"))
private let workspace = RadiusNativeOmniboxSuggestion(id: "root", title: "Open /owned/project", type: "radius-command",
  actionId: "files.workspace", subaction: .init(id: "/owned/project", label: "Files", placeholder: "Search files in /owned/project…"))
private let file = RadiusNativeOmniboxSuggestion(id: "file", title: "App.tsx", subtitle: "src/App.tsx", type: "radius-command", actionId: "files.open:src/App.tsx")
private func request() -> RadiusNativeOmniboxShowRequest {
  .init(promptId: "files", anchorRect: .init(x: 30, y: 30, width: 720, height: 456), initialValue: "",
    actions: [picker], actionsTabEnabled: true, initialActionsMode: true)
}

final class RadiusNativeOmniboxSubactionsTests: XCTestCase {
  func testSingleWorkspaceIsOneStackEntryAndBackReturnsDirectlyToActions() throws {
    let direct = RadiusNativeOmniboxSuggestion(id: "files", title: "Open File Picker", type: "radius-command",
      actionId: "files.picker", subaction: .init(id: "files:%2Fowned%2Fproject", label: "Files", placeholder: "Search files in /owned/project…"))
    var session = RadiusNativeOmniboxSession(request: .init(promptId: "direct", anchorRect: .init(x: 30, y: 30, width: 720, height: 456),
      initialValue: "", actions: [direct], initialActionsMode: true))
    _ = session.edit(displayValue: "file")
    let enter = try XCTUnwrap(session.enterSelectedSubaction())
    XCTAssertEqual(enter.subaction?.path, ["files:%2Fowned%2Fproject"])
    XCTAssertEqual(session.scope?.placeholder, "Search files in /owned/project…")
    XCTAssertTrue(session.apply(.init(suggestions: [file], subaction: enter.subaction)))
    XCTAssertEqual(session.submitResponse()?.selectedSuggestion?.id, "file")
    _ = session.clearScope(preservingDisplayValue: false)
    XCTAssertEqual(session.scope?.label, "Actions")
    XCTAssertEqual(session.displayValue, "file")
    XCTAssertTrue(session.subactionPath.isEmpty)
    XCTAssertFalse(session.apply(.init(suggestions: [file], subaction: enter.subaction)))
  }

  func testEnteringSubactionsKeepsOneSessionAndBackRestoresTheParentQuery() throws {
    var session = RadiusNativeOmniboxSession(request: request())
    _ = session.edit(displayValue: "file")
    XCTAssertNil(session.submitResponse(), "A subaction cannot close the palette")
    let enter = try XCTUnwrap(session.enterSelectedSubaction())
    XCTAssertEqual(enter.subaction?.path, ["files"])
    XCTAssertEqual(session.scope?.label, "Files")
    XCTAssertEqual(session.displayValue, "")
    XCTAssertNil(session.selectedIndex)
    XCTAssertTrue(session.apply(.init(suggestions: [workspace], subaction: enter.subaction)))
    let root = try XCTUnwrap(session.enterSelectedSubaction())
    XCTAssertEqual(root.subaction?.path, ["files", "/owned/project"])
    XCTAssertTrue(session.apply(.init(suggestions: [file], subaction: root.subaction)))
    XCTAssertEqual(session.submitResponse()?.selectedSuggestion?.id, "file")
    let back = session.clearScope(preservingDisplayValue: false)
    XCTAssertEqual(back.subaction?.path, ["files"])
    _ = session.clearScope(preservingDisplayValue: false)
    XCTAssertEqual(session.scope?.label, "Actions")
    XCTAssertEqual(session.displayValue, "file")
    XCTAssertEqual(session.selectedSuggestion?.id, "files")
  }

  func testAsyncResultsAreFencedAcrossTypingBackAndIdenticalQueryReentry() throws {
    var session = RadiusNativeOmniboxSession(request: request())
    let first = try XCTUnwrap(session.enterSelectedSubaction()).subaction
    XCTAssertTrue(session.apply(.init(suggestions: [workspace], subaction: first)))
    let root = try XCTUnwrap(session.enterSelectedSubaction()).subaction
    XCTAssertTrue(session.apply(.init(suggestions: [file], subaction: root)))
    let query = session.edit(displayValue: "app").subaction
    XCTAssertEqual(session.suggestions, [file])
    XCTAssertNil(session.submitResponse(), "A previous query's row cannot execute while refreshing")
    XCTAssertFalse(session.apply(.init(suggestions: [file], subaction: root)))
    XCTAssertTrue(session.apply(.init(suggestions: [file], subaction: query)))
    _ = session.clearScope(preservingDisplayValue: false)
    XCTAssertFalse(session.apply(.init(suggestions: [file], subaction: query)))
    _ = session.clearScope(preservingDisplayValue: false)
    _ = session.enterSelectedSubaction()
    XCTAssertFalse(session.apply(.init(suggestions: [workspace], subaction: first)))
    XCTAssertNil(session.selectedIndex)
  }

  func testCatalogAndChromiumRefreshesCannotOverwriteChildRows() throws {
    var session = RadiusNativeOmniboxSession(request: request())
    let child = try XCTUnwrap(session.enterSelectedSubaction()).subaction
    XCTAssertTrue(session.apply(.init(suggestions: [workspace], subaction: child)))
    _ = session.apply(.init(suggestions: [], actions: [picker]))
    XCTAssertEqual(session.suggestions, [workspace])
    XCTAssertFalse(session.apply(.init(suggestions: [.init(id: "web", title: "Late web result")], sessionId: "web")))
    XCTAssertEqual(session.suggestions, [workspace])
  }

  func testEmptyAndErrorStatesCannotSubmitOrNavigate() throws {
    var session = RadiusNativeOmniboxSession(request: request())
    let child = try XCTUnwrap(session.enterSelectedSubaction()).subaction
    let status = RadiusNativeOmniboxSuggestion(id: "empty", title: "No matching files", type: "radius-subaction-status",
      allowedToBeDefaultMatch: false, actionDisabledReason: "Empty")
    XCTAssertTrue(session.apply(.init(suggestions: [status], subaction: child)))
    XCTAssertNil(session.selectedIndex)
    _ = session.selectSuggestion(at: 0)
    XCTAssertNil(session.submitResponse())
  }

  func testFileRowsKeepTheirPathAndUseLanguageIcons() {
    let presentation = RadiusNativeOmniboxRowPresentation(suggestion: file)
    XCTAssertEqual(presentation.subtitle, "src/App.tsx")
    XCTAssertEqual(presentation.icon, .fileType(.resolve(path: "src/App.tsx")))
    XCTAssertEqual(RadiusNativeOmniboxRowPresentation(suggestion: picker).icon, .systemSymbol("folder"))
  }
}

@MainActor
final class RadiusNativeOmniboxSubactionEditorTests: XCTestCase {
  private func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }

  func testLightDarkNarrowAndWideFileListsKeepBadgeAndInputStable() throws {
    for dark in [false, true] {
      for width: Double in [360, 720] {
        let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 760), styleMask: [.borderless], backing: .buffered, defer: false)
        let editor = RadiusNativeOmniboxEditorView(frame: .zero); editor.commandPalette = true
        window.contentView?.addSubview(editor)
        var events: [RadiusNativeOmniboxInputEvent] = []
        XCTAssertTrue(editor.show(request: .init(promptId: "files", anchorRect: .init(x: 30, y: 30, width: width, height: 456),
          initialValue: "", appearance: dark ? "dark" : "light", actions: [picker], initialActionsMode: true),
          onInput: { events.append($0) }, onResolve: { _ in }))
        defer { editor.dismissActiveSession() }
        XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
        XCTAssertTrue(editor.update(.init(suggestions: [workspace], subaction: events.last?.subaction)))
        for phase in ["projects", "files"] {
          if phase == "files" {
            XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
            XCTAssertTrue(editor.update(.init(suggestions: [file,
              .init(id: "other", title: "App.tsx", subtitle: "packages/another-workspace/src/App.tsx", type: "radius-command", actionId: "files.open:other")], subaction: events.last?.subaction)))
          }
          let badge = try XCTUnwrap(descendants(editor).first { !$0.isHidden && $0.accessibilityIdentifier() == "radius.omnibar.actions-badge" })
          XCTAssertEqual(badge.accessibilityLabel(), "Files mode")
          XCTAssertGreaterThan(badge.bounds.width, 40)
          XCTAssertLessThan(badge.bounds.width, 80)
          XCTAssertTrue(editor.debugTextFieldIsFirstResponder)
          if let directory = ProcessInfo.processInfo.environment["RADIUS_PALETTE_STYLE_RENDER_DIR"] {
            editor.layoutSubtreeIfNeeded()
            let bitmap = try XCTUnwrap(editor.bitmapImageRepForCachingDisplay(in: editor.bounds))
            editor.cacheDisplay(in: editor.bounds, to: bitmap)
            try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(
              to: URL(fileURLWithPath: directory).appendingPathComponent("files-\(phase)-\(dark)-\(Int(width)).png"))
          }
        }
        XCTAssertFalse(window.isVisible)
      }
    }
  }

  func testFilesNavigationKeyboardMouseAccessibilityAndBadge() throws {
    for input in ["keyboard", "mouse", "accessibility"] {
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 760), styleMask: [.borderless], backing: .buffered, defer: false)
      let editor = RadiusNativeOmniboxEditorView(frame: .zero); editor.commandPalette = true
      window.contentView?.addSubview(editor)
      var events: [RadiusNativeOmniboxInputEvent] = [], responses: [RadiusNativeOmniboxResponse] = []
      XCTAssertTrue(editor.show(request: request(), onInput: { events.append($0) }, onResolve: { responses.append($0) }))
      defer { editor.dismissActiveSession() }
      let row = try XCTUnwrap(descendants(editor).first { $0.accessibilityLabel() == "Open File Picker" })
      if input == "keyboard" { XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:)))) }
      else if input == "accessibility" { XCTAssertTrue(row.accessibilityPerformPress()) }
      else {
        row.mouseDown(with: try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown,
          location: row.convert(.init(x: row.bounds.midX, y: row.bounds.midY), to: nil), modifierFlags: [],
          timestamp: 1, windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1)))
      }
      XCTAssertTrue(responses.isEmpty)
      XCTAssertEqual(events.last?.subaction?.path, ["files"])
      XCTAssertTrue(descendants(editor).contains { !$0.isHidden && $0.accessibilityLabel() == "Files mode" })
      XCTAssertTrue(editor.update(.init(suggestions: [workspace], subaction: events.last?.subaction)))
      XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
      XCTAssertEqual(events.last?.subaction?.path, ["files", "/owned/project"])
      XCTAssertTrue(editor.update(.init(suggestions: [file], subaction: events.last?.subaction)))
      XCTAssertTrue(editor.debugTextFieldIsFirstResponder)
      XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
      XCTAssertEqual(responses.count, 1)
      XCTAssertEqual(responses.first?.selectedSuggestion?.id, "file")
      XCTAssertFalse(window.isVisible)
    }
  }

  func testBackspaceAndEscapeNavigateOneLevelWithoutClosing() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 760), styleMask: [.borderless], backing: .buffered, defer: false)
    let editor = RadiusNativeOmniboxEditorView(frame: .zero); editor.commandPalette = true
    window.contentView?.addSubview(editor)
    var events: [RadiusNativeOmniboxInputEvent] = [], responses: [RadiusNativeOmniboxResponse] = []
    XCTAssertTrue(editor.show(request: request(), onInput: { events.append($0) }, onResolve: { responses.append($0) }))
    defer { editor.dismissActiveSession() }
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
    XCTAssertTrue(editor.update(.init(suggestions: [workspace], subaction: events.last?.subaction)))
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.deleteBackward(_:))))
    XCTAssertEqual(events.last?.subaction?.path, ["files"])
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.cancelOperation(_:))))
    XCTAssertEqual(events.last?.subaction?.path, [])
    XCTAssertTrue(responses.isEmpty)
  }
}
