import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativePaletteInteractionTests: XCTestCase {
  private final class Root: NSView { override var isFlipped: Bool { true } }
  private func fixture(_ body: (RadiusNativeOmniboxEditorView, NSWindow, NSView) throws -> Void) rethrows {
    let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 1000, height: 760),
      styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    let root = Root(frame: CGRect(x: 0, y: 0, width: 1000, height: 760)); window.contentView = root
    let editor = RadiusNativeOmniboxEditorView(frame: .zero); editor.commandPalette = true
    root.addSubview(editor)
    defer { editor.dismissActiveSession(); window.close() }
    try body(editor, window, root)
    XCTAssertFalse(window.isVisible)
  }
  private func request(_ id: String = "palette", value: String = "") -> RadiusNativeOmniboxShowRequest {
    .init(promptId: id, targetTabId: 1, sourceNativeLayoutRevision: 1,
      anchorRect: .init(RadiusNativeSidebarBrowserGeometry.searchAnchor(in: CGRect(x: 0, y: 0, width: 1000, height: 760))),
      initialValue: value, placeholder: "Search or Enter URL…")
  }
  private func results(sequence: Int = 1) -> RadiusNativeOmniboxUpdateRequest {
    .init(suggestions: (0..<8).map { (i: Int) in .init(id: "row-\(i)", title: "Owned row \(i)",
      url: "https://example.test/\(i)", requestId: "request", nativeLineIndex: i) },
      selection: .init(line: 0, matchId: "row-0"), defaultIndex: 0, resultSeq: sequence, sessionId: "owned")
  }

  private func contactRequest(dark: Bool = false, width: Double = 720) -> RadiusNativeOmniboxShowRequest {
    let rows: [RadiusNativeOmniboxSuggestion] = [
      .init(id: "terminal", title: "New Terminal", paletteAction: "new-terminal", type: "radius-action"),
      .init(id: "chat", title: "New Chat", paletteAction: "new-chat", type: "radius-action"),
      .init(id: "contact", title: "Contact the team", paletteAction: "contact-team", type: "radius-action"),
    ]
    return .init(promptId: "contact-palette", targetTabId: 1, sourceNativeLayoutRevision: 1,
      anchorRect: .init(x: 140, y: 80, width: width, height: 456), initialValue: "",
      placeholder: "Search or Enter URL…", appearance: dark ? "dark" : "light",
      suggestions: rows, defaultActions: rows)
  }

  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  func testProjectActionsKeepNativeKeyboardMouseAndAccessibilityIdentity() throws {
    let actions: [(String, String)] = [
      ("new-chat-in-project", "New Chat in Project"),
      ("new-chat-in-group", "New Chat Tab in Group"),
      ("new-terminal-in-group", "New Terminal in Group"),
    ]
    let rows: [RadiusNativeOmniboxSuggestion] = actions.map { action, title in
      .init(id: action, title: title, paletteAction: action, type: "radius-action")
    }
    for (index, action) in actions.enumerated() {
      XCTAssertTrue(rows[index].isPaletteAction)
      let presentation = RadiusNativeOmniboxRowPresentation(suggestion: rows[index], commandHeld: true)
      XCTAssertEqual(presentation.affordance, "", "Explicit group creation must not advertise a split")
      XCTAssertEqual(presentation.icon, index == 2 ? .terminal : .systemSymbol("bubble.left"))
      for input in ["keyboard", "mouse", "accessibility"] {
        try fixture { editor, window, _ in
          var responses: [RadiusNativeOmniboxResponse] = []
          var inputs: [RadiusNativeOmniboxInputEvent] = []
          XCTAssertTrue(editor.show(request: .init(promptId: "project", targetTabId: 1,
            anchorRect: .init(x: 140, y: 80, width: 720, height: 456), initialValue: "",
            suggestions: rows, defaultActions: rows), onInput: { inputs.append($0) }, onResolve: { responses.append($0) }))
          editor.debugReplaceText("query")
          editor.debugReplaceText("")
          XCTAssertEqual(editor.debugDiagnostics().suggestionCount, 3)
          let row = try XCTUnwrap(descendants(editor).first { $0.accessibilityLabel() == action.1 })
          let background = try XCTUnwrap(row.subviews.first {
            $0.accessibilityIdentifier() == "radius.omnibar.action-icon-background"
          })
          XCTAssertFalse(background.isHidden)
          if input == "keyboard" {
            let priorInputs = inputs.count
            editor.debugMoveSelection(by: index)
            XCTAssertEqual(editor.debugTextValue, index == 0 ? "" : action.1)
            XCTAssertEqual(inputs.count - priorInputs, index == 0 ? 0 : 1)
            XCTAssertTrue(inputs.dropFirst(priorInputs).allSatisfy { $0.value.isEmpty },
              "An action-label preview must never become the filtering query")
            XCTAssertEqual(editor.debugSuggestionCount, rows.count)
            if index > 0 {
              XCTAssertEqual(editor.debugDiagnostics().selectedRange,
                .init(location: 0, length: action.1.utf16.count))
            }
            XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
          } else if input == "accessibility" {
            XCTAssertTrue(row.accessibilityPerformPress())
          } else {
            row.mouseDown(with: try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown,
              location: row.convert(CGPoint(x: row.bounds.midX, y: row.bounds.midY), to: nil),
              modifierFlags: [.command], timestamp: 1, windowNumber: window.windowNumber,
              context: nil, eventNumber: 1, clickCount: 1, pressure: 1)))
          }
          editor.debugSubmit()
          XCTAssertEqual(responses.count, 1)
          XCTAssertEqual(responses.first?.action, "submit")
          XCTAssertEqual(responses.first?.value, "")
          XCTAssertEqual(responses.first?.selectedSuggestion?.id, action.0)
          XCTAssertEqual(responses.first?.selectedSuggestion?.type, "radius-action")
        }
      }
    }
  }

  func testProjectActionLabelsFitLightAndDarkNarrowPalettes() throws {
    let rows: [RadiusNativeOmniboxSuggestion] = [
      .init(id: "project", title: "New Chat in Project", paletteAction: "new-chat-in-project", type: "radius-action"),
      .init(id: "chat", title: "New Chat Tab in Group", paletteAction: "new-chat-in-group", type: "radius-action"),
      .init(id: "terminal", title: "New Terminal in Group", paletteAction: "new-terminal-in-group", type: "radius-action"),
      .init(id: "contact", title: "Contact the team", paletteAction: "contact-team", type: "radius-action"),
    ]
    for dark in [false, true] {
      try fixture { editor, _, _ in
        XCTAssertTrue(editor.show(request: .init(promptId: "project", targetTabId: 1,
          anchorRect: .init(x: 140, y: 80, width: 360, height: 456), initialValue: "",
          placeholder: "Search or Enter URL…", appearance: dark ? "dark" : "light",
          suggestions: rows, defaultActions: rows), onInput: { _ in }, onResolve: { _ in }))
        for suggestion in rows {
          let title = try XCTUnwrap(descendants(editor).compactMap { $0 as? NSTextField }.first {
            $0.stringValue == suggestion.title
          })
          XCTAssertGreaterThanOrEqual(title.frame.width, title.fittingSize.width)
        }
        if let directory = ProcessInfo.processInfo.environment["RADIUS_OMNIBOX_PROJECT_RENDER_DIR"] {
          editor.layoutSubtreeIfNeeded()
          let bitmap = try XCTUnwrap(editor.bitmapImageRepForCachingDisplay(in: editor.bounds))
          editor.cacheDisplay(in: editor.bounds, to: bitmap)
          try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(
            to: URL(fileURLWithPath: directory).appendingPathComponent("project-\(dark ? "dark" : "light").png"))
        }
      }
    }
  }

  func testContactActionUsesSpeechBubbleAndNeverShowsSplitHint() throws {
    let contact = try XCTUnwrap(contactRequest().suggestions?.last)
    XCTAssertTrue(contact.isPaletteAction)
    for commandHeld in [false, true] {
      let presentation = RadiusNativeOmniboxRowPresentation(suggestion: contact, commandHeld: commandHeld)
      XCTAssertEqual(presentation.icon, .systemSymbol("ellipsis.bubble"))
      XCTAssertEqual(presentation.affordance, "")
    }
    for dark in [false, true] {
      for width: Double in [360, 720] {
        try fixture { editor, _, _ in
          XCTAssertTrue(editor.show(request: contactRequest(dark: dark, width: width), onInput: { _ in }, onResolve: { _ in }))
          let row = try XCTUnwrap(descendants(editor).first { $0.accessibilityLabel() == "Contact the team" })
          let background = try XCTUnwrap(row.subviews.first {
            $0.accessibilityIdentifier() == "radius.omnibar.action-icon-background"
          })
          XCTAssertFalse(background.isHidden)
          XCTAssertFalse(background.isAccessibilityElement())
          XCTAssertTrue(row.hitTest(CGPoint(x: row.frame.midX, y: row.frame.midY)) === row)
          let title = try XCTUnwrap(row.subviews.compactMap { $0 as? NSTextField }.first {
            $0.stringValue == "Contact the team"
          })
          XCTAssertGreaterThanOrEqual(title.frame.width, title.fittingSize.width)
          if let directory = ProcessInfo.processInfo.environment["RADIUS_OMNIBOX_CONTACT_RENDER_DIR"] {
            editor.layoutSubtreeIfNeeded()
            let bitmap = try XCTUnwrap(editor.bitmapImageRepForCachingDisplay(in: editor.bounds))
            editor.cacheDisplay(in: editor.bounds, to: bitmap)
            let data = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
            try data.write(to: URL(fileURLWithPath: directory).appendingPathComponent("contact-\(dark ? "dark" : "light")-\(Int(width)).png"))
          }
        }
      }
    }
  }

  func testContactKeyboardSelectionRestoresAfterTypingAndSubmitsExactlyOnce() {
    fixture { editor, _, _ in
      var responses: [RadiusNativeOmniboxResponse] = []
      var inputs: [RadiusNativeOmniboxInputEvent] = []
      XCTAssertTrue(editor.show(request: contactRequest(), onInput: { inputs.append($0) }, onResolve: { responses.append($0) }))
      editor.debugReplaceText("search")
      editor.debugReplaceText("")
      XCTAssertEqual(editor.debugDiagnostics().suggestionCount, 3)
      let priorInputs = inputs.count
      XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.moveDown(_:))))
      XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.moveDown(_:))))
      XCTAssertEqual(editor.debugSelectedIndex, 2)
      XCTAssertEqual(editor.debugTextValue, "Contact the team")
      XCTAssertEqual(editor.debugDiagnostics().selectedRange, .init(location: 0, length: "Contact the team".utf16.count))
      XCTAssertEqual(editor.debugSuggestionCount, 3)
      XCTAssertEqual(inputs.count - priorInputs, 2)
      XCTAssertTrue(inputs.dropFirst(priorInputs).allSatisfy { $0.value.isEmpty },
        "Previewing an action must not turn its label into a search")
      XCTAssertTrue(editor.debugTextFieldIsFirstResponder)
      XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
      editor.debugSubmit()
      XCTAssertEqual(responses.count, 1)
      XCTAssertEqual(responses.first?.action, "submit")
      XCTAssertEqual(responses.first?.value, "")
      XCTAssertEqual(responses.first?.selectedSuggestion?.id, "contact")
      XCTAssertEqual(responses.first?.selectedSuggestion?.type, "radius-action")
    }
  }

  func testContactMouseAndAccessibilityPressSubmitTheSameAction() throws {
    for accessibility in [false, true] {
      try fixture { editor, window, _ in
        var responses: [RadiusNativeOmniboxResponse] = []
        XCTAssertTrue(editor.show(request: contactRequest(), onInput: { _ in }, onResolve: { responses.append($0) }))
        let row = try XCTUnwrap(descendants(editor).first { $0.accessibilityLabel() == "Contact the team" })
        if accessibility {
          XCTAssertTrue(row.accessibilityPerformPress())
        } else {
          let event = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown,
            location: row.convert(CGPoint(x: row.bounds.midX, y: row.bounds.midY), to: nil),
            modifierFlags: [.command], timestamp: 1, windowNumber: window.windowNumber,
            context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
          row.mouseDown(with: event)
        }
        XCTAssertEqual(responses.count, 1)
        XCTAssertEqual(responses.first?.action, "submit")
        XCTAssertEqual(responses.first?.value, "")
        XCTAssertEqual(responses.first?.selectedSuggestion?.id, "contact")
        XCTAssertEqual(responses.first?.selectedSuggestion?.type, "radius-action")
        XCTAssertEqual(responses.first?.commandHeld == true, !accessibility)
      }
    }
  }

  func testArrowKeysSelectAndReturnKeepsNativeIdentityExactlyOnce() throws {
    try fixture { editor, _, _ in
      var responses: [RadiusNativeOmniboxResponse] = []
      XCTAssertTrue(editor.show(request: request(), onInput: { _ in }, onResolve: { responses.append($0) }))
      XCTAssertTrue(editor.update(results()))
      XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.moveDown(_:))))
      XCTAssertEqual(editor.debugSelectedIndex, 1)
      XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.moveUp(_:))))
      XCTAssertEqual(editor.debugSelectedIndex, 0)
      editor.debugMoveSelection(by: 7)
      XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
      editor.debugSubmit()
      XCTAssertEqual(responses.count, 1)
      XCTAssertEqual(responses.first?.value, "https://example.test/7")
      XCTAssertEqual(responses.first?.selectedSuggestion?.requestId, "request")
      XCTAssertEqual(responses.first?.selectedSuggestion?.nativeLineIndex, 7)
    }
  }

  func testThirtyRepeatedOpenEditEscapeCyclesDoNotLeaveInputOrCallbacksAlive() throws {
    try fixture { editor, _, _ in
      var responses: [RadiusNativeOmniboxResponse] = []
      for index in 0..<30 {
        let id = "cycle-\(index)"
        XCTAssertTrue(editor.show(request: request(id), onInput: { _ in }, onResolve: { responses.append($0) }))
        editor.debugReplaceText("cycle \(index)")
        XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.cancelOperation(_:))))
        XCTAssertFalse(editor.isSessionActive)
        XCTAssertFalse(editor.hide(promptId: id))
        XCTAssertFalse(editor.update(results()))
        XCTAssertEqual(responses.count, index + 1)
        XCTAssertEqual(responses.last?.action, "dismiss")
      }
    }
  }

  func testPromptReplacementRejectsOldDismissAndRestoresCurrentInput() throws {
    try fixture { editor, _, _ in
      var first: [RadiusNativeOmniboxResponse] = [], second: [RadiusNativeOmniboxResponse] = []
      XCTAssertTrue(editor.show(request: request("first"), onInput: { _ in }, onResolve: { first.append($0) }))
      editor.debugReplaceText("discarded")
      XCTAssertTrue(editor.show(request: request("second", value: "current"), onInput: { _ in }, onResolve: { second.append($0) }))
      XCTAssertEqual(first.count, 1)
      XCTAssertFalse(editor.hide(promptId: "first"))
      XCTAssertEqual(editor.debugTextValue, "current")
      XCTAssertTrue(editor.hide(promptId: "second"))
      XCTAssertEqual(second.count, 1)
    }
  }

  func testPalettePasteUndoRedoUsesOnlyOwnedPasteboard() throws {
    try fixture { editor, _, _ in
      XCTAssertTrue(editor.show(request: request(value: "before"), onInput: { _ in }, onResolve: { _ in }))
      let pasteboard = NSPasteboard.withUniqueName()
      defer { pasteboard.releaseGlobally() }
      pasteboard.setString("  https://example.test/a\n\tb  ", forType: .string)
      XCTAssertTrue(editor.debugCommitExternalText(from: pasteboard))
      XCTAssertEqual(editor.debugTextValue, "https://example.test/a b")
      editor.debugUndo(); XCTAssertEqual(editor.debugTextValue, "before")
      editor.debugRedo(); XCTAssertEqual(editor.debugTextValue, "https://example.test/a b")
    }
  }

  func testMarkedTextOwnsReturnEscapeAndArrowKeys() throws {
    try fixture { editor, window, _ in
      var responses: [RadiusNativeOmniboxResponse] = []
      XCTAssertTrue(editor.show(request: request(), onInput: { _ in }, onResolve: { responses.append($0) }))
      let fieldEditor = try XCTUnwrap(window.firstResponder as? NSTextView)
      fieldEditor.setMarkedText("に", selectedRange: NSRange(location: 1, length: 0), replacementRange: NSRange(location: NSNotFound, length: 0))
      XCTAssertTrue(fieldEditor.hasMarkedText())
      for selector in [#selector(NSResponder.insertNewline(_:)), #selector(NSResponder.cancelOperation(_:)), #selector(NSResponder.moveDown(_:)), #selector(NSResponder.moveUp(_:)), #selector(NSResponder.insertTab(_:))] {
        XCTAssertFalse(editor.debugPerformCommand(selector))
      }
      XCTAssertTrue(responses.isEmpty)
      fieldEditor.unmarkText()
      XCTAssertTrue(editor.hide(promptId: "palette"))
    }
  }

  func testResizeKeepsInputSelectionAndRowsBoundedAcrossSmallAndLargeWindows() throws {
    try fixture { editor, _, root in
      XCTAssertTrue(editor.show(request: request(value: "typed"), onInput: { _ in }, onResolve: { _ in }))
      XCTAssertTrue(editor.update(results()))
      editor.debugMoveSelection(by: 7)
      for size in [CGSize(width: 640, height: 360), CGSize(width: 1800, height: 1100), CGSize(width: 800, height: 500)] {
        root.frame.size = size
        let anchor = RadiusNativeSidebarBrowserGeometry.searchAnchor(in: root.bounds)
        XCTAssertTrue(editor.reanchor(anchorRect: .init(anchor), accentColor: "#7DAFEF", appearance: "dark"))
        root.layoutSubtreeIfNeeded()
        let diagnostics = editor.debugDiagnostics()
        XCTAssertTrue(root.bounds.contains(diagnostics.editorFrame.cgRect))
        XCTAssertEqual(diagnostics.editorFrame.x + diagnostics.editorFrame.width / 2, size.width / 2)
        XCTAssertEqual(diagnostics.selectedIndex, 7)
        XCTAssertEqual(diagnostics.suggestionCount, 8)
      }
    }
  }
}
