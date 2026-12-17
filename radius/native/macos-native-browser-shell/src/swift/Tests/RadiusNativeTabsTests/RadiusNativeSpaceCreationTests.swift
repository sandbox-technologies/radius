import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSpaceCreationTests: XCTestCase {
  private final class HoverWindow: NSWindow {
    var pointer = NSPoint(x: -100, y: -100)
    var simulatedKeyWindow = true
    override var isKeyWindow: Bool { simulatedKeyWindow }
    override var mouseLocationOutsideOfEventStream: NSPoint { pointer }
  }

  private final class MenuObservation {
    var items: [String] = []
    var timer: Timer?
  }
  private final class CreationScroll: NSEvent {
    var dx: CGFloat = 0
    var scrollPhase: NSEvent.Phase = .began
    var momentum: NSEvent.Phase = []
    var eventTime: TimeInterval = 0
    var point = CGPoint.zero
    weak var targetWindow: NSWindow?
    override var type: NSEvent.EventType { .scrollWheel }
    override var scrollingDeltaX: CGFloat { dx }
    override var scrollingDeltaY: CGFloat { 0 }
    override var hasPreciseScrollingDeltas: Bool { true }
    override var modifierFlags: NSEvent.ModifierFlags { [] }
    override var phase: NSEvent.Phase { scrollPhase }
    override var momentumPhase: NSEvent.Phase { momentum }
    override var timestamp: TimeInterval { eventTime }
    override var locationInWindow: NSPoint { point }
    override var window: NSWindow? { targetWindow }
  }
  private let options = RadiusNativeSpaceCreationOptions(profileId: "work", profiles: [
    .init(id: "work", name: "Default"), .init(id: "personal", name: "Personal"),
  ])

  func testCreationCueUsesTheBackgroundThemeAndContrastingPlus() throws {
    for dark in [false, true] {
      for hex in ["#7851A9", "#F4C542"] {
        let look = RadiusNativeSpaceLook(appearance: "inherit", colors: [.init(hex: hex, x: 0.3, y: 0.5)],
          glass: true, transparency: 1, grain: 0, shiftWithTabs: false, takeSiteColor: false, drawings: "none")
        let accent = RadiusNativeSpaceCreationEdgeView.themeAccent(look: look, fallback: .systemBlue)
        XCTAssertEqual(accent, NSColor.radiusHex(hex, fallback: .systemBlue))
        let cue = RadiusNativeSpaceCreationEdgeView(frame: .init(x: 0, y: 0, width: 85, height: 700))
        cue.reducedMotion = true
        cue.update(excess: RadiusNativeSpaceCreationOverdrag.activationDistance, dark: dark, accent: accent)
        let layers = try XCTUnwrap(cue.subviews.first?.layer?.sublayers)
        let ring = try XCTUnwrap(layers.first { $0.name == "creation.progress" } as? CAShapeLayer)
        let plus = try XCTUnwrap(layers.first { $0.name == "creation.plus" } as? CAShapeLayer)
        let color = try XCTUnwrap(NSColor(cgColor: try XCTUnwrap(ring.strokeColor))?.usingColorSpace(.sRGB))
        XCTAssertNotEqual(color.redComponent, color.blueComponent, "The armed button retains the theme hue")
        let glyph = try XCTUnwrap(NSColor(cgColor: try XCTUnwrap(plus.strokeColor))?.usingColorSpace(.sRGB))
        XCTAssertEqual(glyph.redComponent, hex == "#F4C542" || dark ? 0 : 1)
      }
    }
    XCTAssertEqual(RadiusNativeSpaceCreationEdgeView.themeAccent(look: nil, fallback: .systemGreen), .systemGreen)
  }

  func testDraftCanPrepareWithoutInstallingAFieldEditorDuringTheSlide() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 320, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let form = RadiusNativeSpaceCreationView(frame: try XCTUnwrap(window.contentView).bounds)
    window.contentView?.addSubview(form)
    form.begin(options: options, dark: false, focusNameField: false)
    XCTAssertNil(form.nameField.currentEditor())
    XCTAssertTrue(window.makeFirstResponder(form.nameField))
    XCTAssertNotNil(form.nameField.currentEditor())
  }

  func testDraftControlsHaveBoundedHoverFeedbackAfterSlidesAndStateUpdates() throws {
    _ = NSApplication.shared
    let window = HoverWindow(contentRect: .init(x: 0, y: 0, width: 400, height: 900),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let canvas = try XCTUnwrap(window.contentView)
    let home = NSView(frame: .init(x: 20, y: 20, width: 320, height: 860))
    canvas.addSubview(home)
    let pages = (0..<2).map { _ in RadiusNativeSpacePageView(frame: home.bounds) }
    let form = RadiusNativeSpaceCreationView(frame: RadiusNativeSpaceTransition.region(in: home.bounds))
    pages[1].addSubview(form)
    var now = 0.0
    let clock = RadiusRowAnimationClock(now: { now }, automaticallyDriven: false)
    let host = RadiusNativeSpacePageHost(clock: clock)
    for index in pages.indices { host.register(pages[index], in: home, presented: index == 0) }
    defer { pages.forEach { host.unregister($0) }; window.close() }
    let controls: [NSButton] = [form.profilePicker, form.themePicker, form.profileInfoButton,
      form.createButton, form.cancelButton]

    for (dark, animated) in [(false, true), (true, true), (false, false)] {
      window.simulatedKeyWindow = !dark
      form.begin(options: options, dark: dark, sourceColor: "purple")
      form.nameField.stringValue = "Hover test"
      form.controlTextDidChange(.init(name: NSControl.textDidChangeNotification))
      XCTAssertTrue(host.select(pages[1], direction: 1, animated: animated))
      now += 0.1; clock.advance()
      canvas.layoutSubtreeIfNeeded()
      for control in controls {
        let label = control.accessibilityIdentifier() ?? control.title
        let frame = control.frame
        window.pointer = .init(x: -100, y: -100)
        control.updateTrackingAreas()
        let rest = control.layer?.backgroundColor
        let title = control.attributedTitle
        let area = control.trackingAreas.first { $0.owner as AnyObject? === control
          && $0.options.contains(.mouseEnteredAndExited) }
        XCTAssertNotNil(area, "\(label) must register hover tracking")
        if let area {
          XCTAssertFalse(area.options.contains(.inVisibleRect), "Unclipped views can have visibleRects larger than their controls")
          XCTAssertEqual(area.rect, control.bounds.intersection(control.visibleRect))
        }
        window.pointer = control.convert(.init(x: control.bounds.maxX + 2, y: control.bounds.midY), to: nil)
        RadiusNativeSidebarPointer.reconcile(in: window)
        XCTAssertEqual(control.layer?.backgroundColor, rest, "Neighboring whitespace is not part of \(label)")
        XCTAssertEqual(control.attributedTitle, title)
        window.pointer = control.convert(.init(x: control.bounds.midX, y: control.bounds.midY), to: nil)
        XCTAssertTrue(canvas.hitTest(canvas.convert(window.pointer, from: nil)) === control)
        // No enter/exit or tracking-area rebuild: replay the actual missing
        // AppKit notification through the common window pointer coordinator.
        RadiusNativeSidebarPointer.reconcile(in: window)
        XCTAssertTrue(control.layer?.backgroundColor != rest || !control.attributedTitle.isEqual(to: title),
          "\(label) must visibly respond to hover")
        if control === form.cancelButton {
          XCTAssertNotEqual(control.layer?.backgroundColor, rest, "Cancel needs a hover background")
        }
        let hoveredBackground = control.layer?.backgroundColor
        let hoveredTitle = control.attributedTitle
        form.update(options: options, dark: dark)
        XCTAssertEqual(control.layer?.backgroundColor, hoveredBackground, "State echoes must not erase hover")
        XCTAssertEqual(control.attributedTitle, hoveredTitle)
        window.pointer = .init(x: -100, y: -100)
        RadiusNativeSidebarPointer.reconcile(in: window)
        XCTAssertEqual(control.layer?.backgroundColor, rest)
        XCTAssertEqual(control.attributedTitle, title)
        XCTAssertEqual(control.frame, frame, "Feedback cannot move the control")
      }
      XCTAssertTrue(host.select(pages[0], direction: -1, animated: animated))
      now += 0.1; clock.advance()
    }
    XCTAssertFalse(window.isVisible, "No global pointer or foreground-window changes")
  }

  func testCancelHoverDoesNotRequireWindowActivationOrClick() throws {
    _ = NSApplication.shared
    let window = HoverWindow(contentRect: .init(x: 0, y: 0, width: 320, height: 600),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.simulatedKeyWindow = false
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let form = RadiusNativeSpaceCreationView(frame: window.contentView!.bounds)
    window.contentView?.addSubview(form)
    for dark in [false, true] {
      form.begin(options: options, dark: dark)
      form.layoutSubtreeIfNeeded()
      let cancel = form.cancelButton
      window.pointer = .init(x: -100, y: -100)
      cancel.updateTrackingAreas()
      let rest = cancel.layer?.backgroundColor
      let area = try XCTUnwrap(cancel.trackingAreas.first { $0.owner as AnyObject? === cancel })
      XCTAssertTrue(area.options.contains(.activeAlways), "Hover must be delivered before window activation")
      XCTAssertFalse(area.options.contains(.activeInKeyWindow))
      let entered = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered,
        location: cancel.convert(.init(x: cancel.bounds.midX, y: cancel.bounds.midY), to: nil),
        modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber,
        context: nil, eventNumber: 0, trackingNumber: 0, userData: nil))
      cancel.mouseEntered(with: entered)
      XCTAssertNotEqual(cancel.layer?.backgroundColor, rest, "Mouse entry alone paints the background")
      window.pointer = entered.locationInWindow
      cancel.updateTrackingAreas()
      form.update(options: options, dark: dark)
      XCTAssertNotEqual(cancel.layer?.backgroundColor, rest, "Inactive-window reconciliation preserves hover")
      cancel.mouseExited(with: entered)
      XCTAssertEqual(cancel.layer?.backgroundColor, rest)
      XCTAssertFalse(window.isKeyWindow)
    }
  }

  func testPickerHoverUsesSharedTimingAndStopsImmediatelyWhenDisabledOrReducedMotion() throws {
    _ = NSApplication.shared
    let window = HoverWindow(contentRect: .init(x: 0, y: 0, width: 320, height: 600),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let form = RadiusNativeSpaceCreationView(frame: .init(x: 0, y: 0, width: 320, height: 600))
    window.contentView?.addSubview(form)
    form.begin(options: options, dark: false)
    for picker in [form.profilePicker, form.themePicker] {
      picker.updateTrackingAreas()
      let rest = picker.layer?.backgroundColor
      let entered = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered,
        location: picker.convert(.init(x: picker.bounds.midX, y: picker.bounds.midY), to: nil),
        modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil,
        eventNumber: 1, trackingNumber: 0, userData: nil))
      picker.mouseEntered(with: entered)
      XCTAssertNotEqual(picker.layer?.backgroundColor, rest, "Input changes the model immediately")
      if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
        XCTAssertEqual(picker.layer?.animation(forKey: "space-picker-hover")?.duration,
          RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000)
      }
      picker.isEnabled = false
      XCTAssertEqual(picker.layer?.backgroundColor, rest)
      XCTAssertNil(picker.layer?.animation(forKey: "space-picker-hover"))
      picker.mouseEntered(with: entered)
      XCTAssertEqual(picker.layer?.backgroundColor, rest)
      picker.isEnabled = true
      picker.interactionReducedMotion = true
      XCTAssertNil(picker.layer?.animation(forKey: "space-picker-hover"))
      picker.mouseExited(with: entered)
      XCTAssertEqual(picker.layer?.backgroundColor, rest)
      picker.mouseEntered(with: entered)
      XCTAssertNotEqual(picker.layer?.backgroundColor, rest)
      XCTAssertNil(picker.layer?.animation(forKey: "space-picker-hover"))
    }
    XCTAssertFalse(window.isVisible)
  }

  func testDraftValidationCancellationAndExactlyOneCreateWhilePending() {
    let view = RadiusNativeSpaceCreationView(frame: .init(x: 0, y: 0, width: 320, height: 600))
    var created: [[String]] = [], cancellations = 0
    view.onCreate = { created.append([$0, $1, $2, $3]) }
    view.onCancel = { cancellations += 1 }
    view.begin(options: options, dark: false)
    let draft = view.draftId
    XCTAssertFalse(view.createButton.isEnabled)
    for invalid in ["   ", String(repeating: "a", count: 81)] {
      view.nameField.stringValue = invalid
      view.controlTextDidChange(.init(name: NSControl.textDidChangeNotification))
      view.createButton.performClick(nil)
      XCTAssertTrue(created.isEmpty)
    }
    view.nameField.stringValue = "  Research  "
    view.controlTextDidChange(.init(name: NSControl.textDidChangeNotification))
    XCTAssertTrue(view.createButton.isEnabled)
    view.createButton.performClick(nil); view.createButton.performClick(nil)
    XCTAssertEqual(created, [[draft, "work", "Research", "blue"]])
    XCTAssertTrue(view.pending)
    XCTAssertTrue(view.cancelButton.isEnabled)
    view.cancelOperation(nil)
    XCTAssertEqual(cancellations, 1)
    view.complete(error: "Retry")
    view.createButton.performClick(nil)
    XCTAssertEqual(created.last?.first, draft, "Retries keep the idempotency key")
    view.complete(error: nil)
    view.cancelButton.performClick(nil)
    XCTAssertEqual(cancellations, 2)
    view.begin(options: options, dark: true)
    XCTAssertNotEqual(view.draftId, draft)
    XCTAssertEqual(view.nameField.stringValue, "")
    XCTAssertFalse(view.createButton.isEnabled)
  }

  func testPendingCancellationRetiresLateResultsWithoutAffectingTheNextDraft() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 800),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let content = try XCTUnwrap(window.contentView)
    let source = NSView(frame: content.bounds)
    content.addSubview(source)
    let state = RadiusNativeBrowserShellState(revision: 1, shellId: "cancel-creation",
      spaces: [.init(id: "work", name: "Work", color: "#7DAFEF", active: true)],
      spaceCreation: options, activeTabId: 7, sidebarWidth: 320,
      singlePaneLayout: .init(enabled: true, targetWebContentsId: 7),
      tabs: [.init(tabId: 7, title: "Page", url: "https://example.test", active: true)])
    var intents: [[String: Any]] = []
    let suite = "RadiusNativeSpaceCreationTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { intents.append($0) }, sidebarPreferenceStore: .init(defaults: defaults))
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    controller.debugSetReducedMotion(true)
    func find<T: NSView>(_ type: T.Type, in view: NSView) -> T? {
      if let result = view as? T { return result }
      return view.subviews.lazy.compactMap { find(type, in: $0) }.first
    }
    let form = try XCTUnwrap(find(RadiusNativeSpaceCreationView.self, in: content))
    let plus = try XCTUnwrap(find(RadiusNativeAddSpaceButton.self, in: content))
    func submit(_ name: String) throws -> [String: Any] {
      plus.sendAction(plus.action!, to: plus.target)
      XCTAssertFalse(form.isHidden)
      form.nameField.stringValue = name
      form.controlTextDidChange(.init(name: NSControl.textDidChangeNotification))
      form.createButton.performClick(nil)
      XCTAssertTrue(form.pending)
      return try XCTUnwrap(intents.last)
    }
    func acknowledge(_ command: [String: Any], status: String) throws -> Bool {
      let result: [String: Any] = ["protocolVersion": command["protocolVersion"]!, "shellId": state.shellId,
        "commandId": command["commandId"]!, "sourceRevision": command["sourceRevision"]!,
        "sourceNativeRevision": command["sourceNativeRevision"]!,
        "sourceNativeLayoutRevision": command["sourceNativeLayoutRevision"]!, "status": status]
      return controller.acknowledge(commandResult: try JSONDecoder().decode(RadiusNativeShellCommandResult.self,
        from: JSONSerialization.data(withJSONObject: result)))
    }
    let old = try submit("Cancelled")
    XCTAssertTrue(form.cancelButton.isEnabled)
    form.cancelButton.performClick(nil)
    XCTAssertTrue(form.isHidden)
    XCTAssertEqual(intents.last?["action"] as? String, "cancel-space-creation")
    XCTAssertEqual(intents.last?["draftId"] as? String, old["draftId"] as? String)
    let current = try submit("Keep this draft")
    XCTAssertNotEqual(current["draftId"] as? String, old["draftId"] as? String)
    for status in ["accepted", "failed"] {
      XCTAssertFalse(try acknowledge(old, status: status))
      XCTAssertTrue(form.pending)
      XCTAssertFalse(form.isHidden)
      XCTAssertEqual(form.nameField.stringValue, "Keep this draft")
    }
    XCTAssertTrue(try acknowledge(current, status: "accepted"))
    XCTAssertTrue(form.isHidden)
    XCTAssertEqual(intents.filter { $0["action"] as? String == "cancel-space-creation" }.count, 1)
    let escaped = try submit("Escape me")
    form.cancelOperation(nil)
    XCTAssertTrue(form.isHidden)
    XCTAssertEqual(intents.last?["draftId"] as? String, escaped["draftId"] as? String)
    XCTAssertEqual(intents.last?["action"] as? String, "cancel-space-creation")
  }

  func testCreateButtonUsesCustomThemeAndKeepsItAcrossValidationAndProfileUpdates() throws {
    let view = RadiusNativeSpaceCreationView(frame: .init(x: 0, y: 0, width: 320, height: 600))
    for dark in [false, true] {
      for hex in ["#E8DACB", "#31204F", "#999999", "#D5E3F2"] {
        let look = RadiusNativeSpaceLook(appearance: "inherit", colors: [.init(hex: hex, x: 0.3, y: 0.5)],
          glass: true, transparency: 1, grain: 0, shiftWithTabs: false, takeSiteColor: false, drawings: "none")
        view.begin(options: options, dark: dark, sourceColor: "blue", sourceLook: look)
        let expected = resolvedActionColor(hex)
        XCTAssertFalse(view.createButton.isEnabled)
        XCTAssertEqual(view.createButton.accentColor, expected)
        XCTAssertEqual(view.createButton.attributedTitle.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor,
          .white)
        view.nameField.stringValue = "Custom theme"
        view.profilePicker.selectItem(at: 1)
        view.update(options: options, dark: !dark)
        XCTAssertTrue(view.createButton.isEnabled)
        XCTAssertEqual(view.createButton.accentColor, expected)
        let painted = try XCTUnwrap(view.createButton.layer?.backgroundColor)
        let rgb = try XCTUnwrap(NSColor(cgColor: painted)?.usingColorSpace(.sRGB))
        XCTAssertEqual(rgb.redComponent, expected.redComponent, accuracy: 0.002)
        XCTAssertEqual(rgb.greenComponent, expected.greenComponent, accuracy: 0.002)
        XCTAssertEqual(rgb.blueComponent, expected.blueComponent, accuracy: 0.002)
        view.themePicker.selectItem(at: 2) // Explicitly choose Green.
        view.themePicker.sendAction(view.themePicker.action!, to: view.themePicker.target)
        view.update(options: options, dark: dark)
        XCTAssertEqual(view.createButton.accentColor, resolvedActionColor("#7BD3A0"))
      }
    }
    view.begin(options: options, dark: false, sourceColor: "blue")
    XCTAssertEqual(view.createButton.accentColor, resolvedActionColor("#7DAFEF"),
      "Starting another draft must not retain the previous custom color")
  }

  private func resolvedActionColor(_ hex: String) -> NSColor {
    let source = NSColor.radiusHex(hex, fallback: .systemBlue).usingColorSpace(.sRGB)!
    let fill = RadiusNativeActionColor.resolve(.init(
      red: source.redComponent, green: source.greenComponent, blue: source.blueComponent),
      increasedContrast: NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast)
    return NSColor(srgbRed: fill.red, green: fill.green, blue: fill.blue, alpha: 1)
  }

  func testCreateButtonKeepsWhiteTextReadableWhenHoveredAndPressed() throws {
    for dark in [false, true] {
      for hex in ["#E8DACB", "#999999", "#D5E3F2", "#7BD3A0"] {
        let window = HoverWindow(contentRect: .init(x: 0, y: 0, width: 320, height: 600),
          styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let view = RadiusNativeSpaceCreationView(frame: .init(x: 0, y: 0, width: 320, height: 600))
        window.contentView?.addSubview(view)
        let look = RadiusNativeSpaceLook(appearance: "inherit", colors: [.init(hex: hex, x: 0.3, y: 0.5)],
          glass: true, transparency: 1, grain: 0, shiftWithTabs: false, takeSiteColor: false, drawings: "none")
        view.begin(options: options, dark: dark, sourceColor: "blue", sourceLook: look)
        view.nameField.stringValue = "Readable action"
        view.update(options: options, dark: dark)
        view.layoutSubtreeIfNeeded()
        let button = view.createButton
        XCTAssertTrue(button.isEnabled)
        let event = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero,
          modifierFlags: [], timestamp: 1, windowNumber: 0, context: nil,
          eventNumber: 1, trackingNumber: 1, userData: nil))
        let normal = button.layer?.backgroundColor
        button.mouseEntered(with: event)
        XCTAssertNotEqual(button.layer?.backgroundColor, normal)
        for pressed in [false, true] {
          button.highlight(pressed)
          let fill = try XCTUnwrap(NSColor(cgColor: XCTUnwrap(button.layer?.backgroundColor))?.usingColorSpace(.sRGB))
          let luminance = RadiusNativeActionColor.luminance(.init(
            red: fill.redComponent, green: fill.greenComponent, blue: fill.blueComponent))
          XCTAssertGreaterThanOrEqual(1.05 / (luminance + 0.05),
            NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast ? 7 : 4.5)
          XCTAssertEqual(button.attributedTitle.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor, .white)
        }
        button.highlight(false)
        button.mouseExited(with: event)
        XCTAssertEqual(button.layer?.backgroundColor, normal)
        XCTAssertFalse(window.isVisible)
      }
    }
  }

  func testInheritsEverySourceSpaceThemeAndKeepsExplicitChangesAcrossUpdates() {
    let view = RadiusNativeSpaceCreationView(frame: .init(x: 0, y: 0, width: 320, height: 600))
    var createdColor: String?
    view.onCreate = { _, _, _, color in createdColor = color }
    for dark in [false, true] {
      for theme in RadiusNativeSpaceCreationView.themes {
        view.begin(options: options, dark: dark, sourceColor: theme.hex.lowercased())
        XCTAssertEqual(view.color, theme.id)
        XCTAssertEqual(view.colorHex, theme.hex)
        XCTAssertEqual(view.themePicker.item(at: 0)?.title, "Theme: \(theme.name)")
        view.profilePicker.selectItem(at: 1)
        view.nameField.stringValue = "Inherited theme"
        view.update(options: options, dark: !dark)
        view.createButton.performClick(nil)
        XCTAssertEqual(createdColor, theme.id, "Changing Profile must not replace the source Space's theme")
        view.complete(error: "Retry")
        XCTAssertEqual(view.color, theme.id)
      }
    }
    view.begin(options: options, dark: false, sourceColor: "pink")
    view.themePicker.selectItem(at: 2) // Green.
    view.themePicker.sendAction(view.themePicker.action!, to: view.themePicker.target)
    view.update(options: options, dark: true)
    XCTAssertEqual(view.color, "green", "State acknowledgements must not reset an explicit theme choice")
    view.begin(options: options, dark: false, sourceColor: "#EC9A7C")
    XCTAssertEqual(view.color, "orange", "A new draft inherits its own origin, not the previous draft's choice")
  }

  func testPickerKeepsProfileIdentityAndInvalidatesRemovedProfiles() {
    let view = RadiusNativeSpaceCreationView(frame: .init(x: 0, y: 0, width: 320, height: 600))
    view.begin(options: options, dark: false)
    view.profilePicker.selectItem(at: 1)
    view.nameField.stringValue = "Hobbies"
    view.update(options: options, dark: true)
    XCTAssertEqual(view.profilePicker.selectedItem?.representedObject as? String, "personal")
    XCTAssertTrue(view.createButton.isEnabled)
    view.update(options: .init(profileId: "work", profiles: [.init(id: "work", name: "Default")]), dark: true)
    XCTAssertFalse(view.createButton.isEnabled)
  }

  func testButtonsStayInsideShortAndTallSidebars() {
    for width: CGFloat in [180, 260, 320, 600] {
      for height: CGFloat in [232, 400, 800, 1040] {
        let view = RadiusNativeSpaceCreationView(frame: .init(x: 0, y: 0, width: width, height: height))
        view.begin(options: options, dark: false)
        view.layoutSubtreeIfNeeded()
        XCTAssertTrue(view.bounds.contains(view.createButton.frame))
        XCTAssertTrue(view.bounds.contains(view.cancelButton.frame))
        XCTAssertEqual(view.createButton.frame.minX, width - view.createButton.frame.maxX)
        XCTAssertEqual(view.createButton.frame.width, view.cancelButton.frame.width)
        XCTAssertEqual(view.bounds.maxY - view.cancelButton.frame.maxY, 14, "Actions stay anchored above the dock")
        XCTAssertFalse(view.createButton.frame.intersects(view.cancelButton.frame))
        XCTAssertLessThanOrEqual(view.bodyScroll.frame.maxY, view.createButton.frame.minY - 48)
        let body = view.bodyScroll.documentView!
        XCTAssertGreaterThanOrEqual(body.frame.height, view.bodyScroll.bounds.height)
        for control in [view.nameField, view.profilePicker, view.themePicker] {
          XCTAssertTrue(body.bounds.contains(control.convert(control.bounds, to: body)))
        }
        let before = view.createButton.frame
        view.bodyScroll.contentView.scroll(to: .init(x: 0, y: max(0, body.frame.height - view.bodyScroll.bounds.height)))
        XCTAssertEqual(view.createButton.frame, before, "Overflow scrolls the form, never the actions")
      }
    }
  }

  func testHeaderStartsWithTitleWithoutArtworkOrReservedArtworkSpace() throws {
    for width: CGFloat in [180, 320, 600] {
      for dark in [false, true] {
        let view = RadiusNativeSpaceCreationView(frame: .init(x: 0, y: 0, width: width, height: 600))
        view.begin(options: options, dark: dark)
        view.layoutSubtreeIfNeeded()
        let body = try XCTUnwrap(view.bodyScroll.documentView)
        XCTAssertTrue(body.subviews.compactMap { $0 as? NSImageView }.isEmpty)
        let labels = body.subviews.compactMap { $0 as? NSTextField }
        let heading = try XCTUnwrap(labels.first { $0.stringValue == "Create a Space" })
        let detail = try XCTUnwrap(labels.first { $0 !== heading })
        let nameRow = try XCTUnwrap(view.nameField.superview)
        XCTAssertEqual(heading.frame.minY, RadiusNativeSpaceCreationLayout.topInset)
        XCTAssertEqual(heading.frame.midX, body.bounds.midX)
        XCTAssertEqual(detail.frame.minY - heading.frame.maxY, 8)
        XCTAssertEqual(nameRow.frame.minY - detail.frame.maxY, 16)
        XCTAssertEqual(nameRow.frame.minX, heading.frame.minX)
        XCTAssertEqual(nameRow.frame.width, heading.frame.width)
      }
    }
  }

  func testFormGridHasSharedColumnsCenterlinesAndBoundedProfileChips() {
    let font = NSFont.systemFont(ofSize: 13, weight: .medium)
    let labelWidth = "Profile".size(withAttributes: [.font: font]).width
    for sidebarWidth: CGFloat in [180, 220, 240, 260, 320, 333, 600] {
      for name in ["A", "Default", "A very long profile name that needs to truncate", "仕事用のプロフィール"] {
        let width = sidebarWidth - RadiusNativeSpaceCreationLayout.inset * 2
        let rows = RadiusNativeSpaceFormGeometry(width: width, top: 192, profileLabelWidth: labelWidth,
          profileTitleWidth: name.size(withAttributes: [.font: font]).width)
        XCTAssertEqual(rows.name.height, 36)
        XCTAssertEqual(rows.theme.height, 36)
        XCTAssertEqual(rows.profile.minY - rows.name.maxY, 8)
        XCTAssertEqual(rows.theme.minY - rows.profile.maxY, 8)
        XCTAssertEqual(rows.name.minX, sidebarWidth - rows.name.maxX)
        XCTAssertEqual(rows.profile.minX, rows.theme.minX)
        XCTAssertEqual(rows.profile.width, rows.theme.width)
        XCTAssertGreaterThanOrEqual(rows.profileChip.width, 64)
        XCTAssertTrue(CGRect(origin: .zero, size: rows.profile.size).contains(rows.profileChip))
        XCTAssertFalse(rows.profileLabel.intersects(rows.profileChip))
        XCTAssertEqual(rows.profileChip.height, 24)
        if !rows.stackedProfile {
          XCTAssertEqual(rows.profileChip.midY, rows.profileLabel.midY)
          XCTAssertEqual(rows.profileChip.minX - rows.profileLabel.maxX, 8)
          XCTAssertLessThanOrEqual(rows.profileChip.maxX + 8,
            RadiusNativeSpaceFormGeometry.trailingIcon(in: .init(origin: .zero, size: rows.profile.size)).minX)
        }
        let view = RadiusNativeSpaceCreationView(frame: .init(x: 0, y: 0, width: sidebarWidth, height: 600))
        view.begin(options: .init(profileId: "p", profiles: [.init(id: "p", name: name)]), dark: false)
        view.layoutSubtreeIfNeeded()
        let picker = view.themePicker
        XCTAssertEqual(picker.symbol.frame.midY, picker.disclosure.frame.midY)
        XCTAssertEqual(picker.symbol.frame.midY, picker.text.frame.midY)
        XCTAssertEqual(picker.symbol.frame.minX, picker.bounds.maxX - picker.disclosure.frame.maxX)
        XCTAssertEqual(picker.text.frame.minX - picker.symbol.frame.maxX, 8)
        XCTAssertEqual(picker.text.font, view.profilePicker.text.font)
        let info = view.profileInfoButton
        XCTAssertEqual(info.frame.size, CGSize(width: 28, height: 28))
        XCTAssertEqual(info.frame.midX, picker.disclosure.frame.midX)
        XCTAssertEqual(info.frame.midY, RadiusNativeSpaceFormGeometry.rowHeight / 2)
        XCTAssertFalse(info.frame.intersects(view.profilePicker.frame))
        XCTAssertTrue(info.superview!.bounds.contains(info.frame))
        XCTAssertEqual(info.accessibilityRole(), .button)
        XCTAssertNotNil(info.action)
        XCTAssertEqual(view.nameField.frame.minX + RadiusNativeSpaceFormGeometry.textInset(for: view.nameField),
          picker.text.frame.minX, accuracy: 0.001)
        XCTAssertEqual(view.nameField.frame.minY + view.nameField.firstBaselineOffsetFromTop - view.nameField.font!.capHeight / 2,
          picker.text.frame.midY, accuracy: 0.001)
        XCTAssertEqual(picker.hitTest(picker.frame.origin), picker, "The full theme row remains a native menu target")
        for control in [picker, view.profilePicker] {
          let native = NSPopUpButton(frame: control.frame, pullsDown: control.pullsDown)
          XCTAssertEqual(control.accessibilityRole(), native.accessibilityRole())
          XCTAssertEqual(control.acceptsFirstResponder, native.acceptsFirstResponder)
        }
      }
    }
  }

  func testDuplicateProfileNamesKeepTheirDistinctIds() {
    let view = RadiusNativeSpaceCreationView(frame: .init(x: 0, y: 0, width: 320, height: 600))
    let choices = RadiusNativeSpaceCreationOptions(profileId: "second", profiles: [
      .init(id: "first", name: "Profile"), .init(id: "second", name: "Profile"),
    ])
    view.begin(options: choices, dark: false)
    XCTAssertEqual(view.profilePicker.numberOfItems, 2)
    XCTAssertEqual(view.profilePicker.selectedItem?.representedObject as? String, "second")
    let item = view.profilePicker.selectedItem
    view.update(options: choices, dark: true)
    XCTAssertTrue(view.profilePicker.selectedItem === item, "Unrelated shell updates do not rebuild an open picker")
  }

  func testOverdragOpensDraftOnlyAfterHeldReleaseAndConsumesItsMomentum() throws {
    guard let displayID = ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init) else {
      throw XCTSkip("Run under macos-virtual-display-lab for native overdrag routing")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = NSPanel(contentRect: .init(x: screen.frame.minX + 40, y: screen.frame.minY + 40,
      width: 900, height: 700), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let canvas = try XCTUnwrap(window.contentView)
    let source = NSView(frame: canvas.bounds); canvas.addSubview(source)
    let state = RadiusNativeBrowserShellState(shellId: "creation-overdrag",
      spaces: [.init(id: "only", name: "Default", color: "#7DAFEF", active: true)],
      spaceCreation: options,
      spaceLook: .init(appearance: "inherit", colors: [.init(hex: "#B47FE8", x: 0.4, y: 0.5)],
        glass: true, transparency: 1, grain: 0, shiftWithTabs: false, takeSiteColor: false, drawings: "none"),
      sidebarWidth: 260)
    var intents: [[String: Any]] = []
    var geometries: [RadiusNativeBrowserGeometry] = []
    let suite = "RadiusNativeSpaceCreationOverdragTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { intents.append($0) }, geometryHandler: { geometries.append($0) },
      sidebarPreferenceStore: .init(defaults: defaults))
    XCTAssertTrue(controller.attach())
    controller.debugSetReducedMotion(false)
    defer { controller.detach() }
    window.orderFront(nil); canvas.layoutSubtreeIfNeeded()
    XCTAssertTrue(screen.frame.contains(window.frame))
    XCTAssertFalse(window.isKeyWindow)
    func find<T: NSView>(_ type: T.Type, in view: NSView) -> T? {
      if let result = view as? T { return result }
      return view.subviews.lazy.compactMap { find(type, in: $0) }.first
    }
    let form = try XCTUnwrap(find(RadiusNativeSpaceCreationView.self, in: canvas))
    let footer = try XCTUnwrap(find(RadiusNativeSpacesView.self, in: canvas))
    let navigation = try XCTUnwrap(find(RadiusNativeNavigationControlsView.self, in: canvas))
    let pageActions = navigation.subviews.filter {
      ["radius.toolbar.navigate-back", "radius.toolbar.navigate-forward", "radius.toolbar.reload"]
        .contains($0.accessibilityIdentifier())
    }
    XCTAssertEqual(pageActions.count, 3)
    let pager = RadiusNativeSpacePageHost.forWindow(window)
    @discardableResult
    func send(_ dx: CGFloat = 0, phase: NSEvent.Phase = .began,
      momentum: NSEvent.Phase = [], time: TimeInterval) -> NSEvent? {
      let event = CreationScroll()
      event.dx = dx; event.scrollPhase = phase; event.momentum = momentum; event.eventTime = time
      event.targetWindow = window; event.point = canvas.convert(.init(x: 120, y: 300), to: nil)
      return controller.handleSpaceSwipeEvent(event)
    }
    func assertSavedSpaceUnchanged(file: StaticString = #filePath, line: UInt = #line) {
      let dots = (footer.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
      XCTAssertEqual(dots.count, 1, file: file, line: line)
      XCTAssertTrue(intents.isEmpty, "Peeking and opening a draft cannot persist a Space", file: file, line: line)
    }
    func captureSidebar(_ name: String) throws {
      guard let directory = ProcessInfo.processInfo.environment["RADIUS_OVERDRAG_TEST_CAPTURE"] else { return }
      let output = URL(fileURLWithPath: directory, isDirectory: true)
      try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
      canvas.layoutSubtreeIfNeeded(); canvas.displayIfNeeded()
      let rect = CGRect(x: 0, y: 0, width: 266, height: canvas.bounds.height)
      let bitmap = try XCTUnwrap(canvas.bitmapImageRepForCachingDisplay(in: rect))
      canvas.cacheDisplay(in: rect, to: bitmap)
      let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
      try png.write(to: output.appendingPathComponent(name + ".png"))
    }

    XCTAssertNil(send(-80, time: 1))
    XCTAssertFalse(pager.creationEdge.isHidden)
    for action in pageActions {
      XCTAssertEqual(action.layer?.transform.m41 ?? 0, -pager.position * pager.surface.bounds.width, accuracy: 0.001)
      XCTAssertFalse(action.isHidden)
      XCTAssertTrue(action.isAccessibilityHidden())
    }
    let glow = try XCTUnwrap(pager.creationEdge.layer?.sublayers?.first as? CAGradientLayer)
    let glowColor = try XCTUnwrap((glow.colors as? [CGColor])?.first)
    let rgb = try XCTUnwrap(NSColor(cgColor: glowColor)?.usingColorSpace(.sRGB))
    XCTAssertEqual(rgb.redComponent, 180.0 / 255, accuracy: 0.001, "The cue follows the saved purple background, not the old blue Space dot")
    XCTAssertTrue(form.isHidden)
    XCTAssertNil(send(phase: .ended, time: 2))
    pager.settle()
    XCTAssertTrue(form.isHidden, "A long hold below the distance threshold is insufficient")
    XCTAssertTrue(pager.creationEdge.isHidden)
    assertSavedSpaceUnchanged()

    XCTAssertNil(send(-180, time: 3))
    XCTAssertNil(send(phase: .ended, time: 3.05))
    pager.settle()
    XCTAssertTrue(form.isHidden, "Crossing the threshold alone cannot open the draft")
    XCTAssertNil(send(-180, time: 4))
    XCTAssertNil(send(180, phase: .changed, time: 4.2))
    XCTAssertTrue(pager.creationEdge.isHidden)
    XCTAssertNil(send(phase: .ended, time: 4.4))
    pager.settle()
    XCTAssertTrue(form.isHidden, "Reversing disarms even after a sufficiently long hold")
    XCTAssertNil(send(-180, time: 5))
    XCTAssertNil(send(phase: .cancelled, time: 5.3))
    pager.settle()
    XCTAssertTrue(form.isHidden, "A cancelled event never creates a draft")

    XCTAssertNil(send(-180, time: 5.4))
    let originalSize = canvas.bounds.size
    let originalPagerSize = pager.surface.bounds.size
    window.setContentSize(.init(width: originalSize.width + 40, height: originalSize.height + 40))
    source.frame = canvas.bounds
    controller.update(state: state, animated: false)
    canvas.layoutSubtreeIfNeeded()
    XCTAssertNotEqual(pager.surface.bounds.size, originalPagerSize, "The fixture must change live gesture geometry")
    send(phase: .ended, time: 5.8)
    XCTAssertTrue(form.isHidden, "Resizing invalidates an armed overdrag before release")
    if !form.isHidden { form.cancelButton.sendAction(form.cancelButton.action!, to: form.cancelButton.target) }
    pager.settle()
    window.setContentSize(originalSize); source.frame = canvas.bounds
    controller.update(state: state, animated: false)
    canvas.layoutSubtreeIfNeeded()

    XCTAssertNil(send(-180, time: 6))
    let releasePosition = pager.position
    XCTAssertTrue(form.isHidden)
    let edgeFrame = pager.creationEdge.convert(pager.creationEdge.bounds, to: canvas)
    let cardFrame = try XCTUnwrap(geometries.last?.browserCardFrame?.cgRect)
    XCTAssertEqual(edgeFrame.maxX, cardFrame.minX, accuracy: 0.001,
      "The glow reaches the page boundary, including the sidebar's trailing gutter")
    try captureSidebar("armed-edge")
    XCTAssertNil(send(phase: .ended, time: 6.2))
    XCTAssertFalse(form.isHidden, "Release includes stationary hold time without changed samples")
    XCTAssertEqual(geometries.last?.spaceCreationActive, false, "The outgoing page stays mounted until its header leaves")
    XCTAssertEqual(pager.position, releasePosition, "Opening continues from the finger's release position")
    let draftID = form.draftId
    for (phase, time) in [(NSEvent.Phase.began, 6.21), (.changed, 6.3), (.ended, 6.4)] {
      XCTAssertNil(send(-200, phase: [], momentum: phase, time: time))
      XCTAssertEqual(form.draftId, draftID)
    }
    pager.settle()
    XCTAssertEqual(pager.position, 1)
    XCTAssertEqual(geometries.last?.spaceCreationActive, true)
    XCTAssertTrue(pageActions.allSatisfy { $0.isHidden && $0.isAccessibilityHidden() })
    try captureSidebar("created-draft")
    assertSavedSpaceUnchanged()
    form.cancelButton.sendAction(form.cancelButton.action!, to: form.cancelButton.target)
    pager.settle()
    XCTAssertTrue(form.isHidden)
    XCTAssertEqual(geometries.last?.spaceCreationActive, false)
    XCTAssertTrue(pageActions.allSatisfy { !$0.isHidden && CATransform3DIsIdentity($0.layer!.transform) })

    controller.debugSetReducedMotion(true)
    XCTAssertNil(send(-180, time: 7))
    XCTAssertEqual(pager.position, 0, "Reduced Motion preserves the cue without moving the sidebar")
    XCTAssertFalse(pager.creationEdge.isHidden)
    XCTAssertNil(send(phase: .ended, time: 7.2))
    XCTAssertFalse(form.isHidden)
    XCTAssertFalse(pager.isAnimating)
    XCTAssertTrue(pageActions.allSatisfy(\.isHidden))
    assertSavedSpaceUnchanged()
    XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
  }

  func testLeadingPlusOpensOneDraftWithoutAppendingDotsAndPreservesCancelSubmitAndMenuEntry() throws {
    guard let displayID = ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init) else {
      throw XCTSkip("Run under macos-virtual-display-lab for native sidebar verification")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = NSPanel(contentRect: .init(x: screen.frame.minX + 40, y: screen.frame.minY + 40,
      width: 900, height: 1000), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    XCTAssertTrue(screen.frame.contains(window.frame))
    let source = NSView(frame: window.contentView!.bounds)
    window.contentView!.addSubview(source)
    func makeState(requestId: Int = 0, dark: Bool = false) -> RadiusNativeBrowserShellState {
      .init(revision: 1, shellId: "create-space-ui",
        spaces: [.init(id: "work", name: "Default", color: "#7DAFEF", active: true)],
        spaceCreation: .init(profileId: "work", requestId: requestId, profiles: options.profiles),
        dark: dark, activeTabId: 7, sidebarWidth: 320,
        singlePaneLayout: .init(enabled: true, targetWebContentsId: 7),
        tabs: [.init(tabId: 7, title: "Retained page", url: "https://example.test", active: true, canGoBack: true)])
    }
    var state = makeState()
    var intents: [[String: Any]] = []
    var geometries: [RadiusNativeBrowserGeometry] = []
    let suite = "RadiusNativeSpaceCreationTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { intents.append($0) }, geometryHandler: { geometries.append($0) },
      sidebarPreferenceStore: .init(defaults: defaults))
    XCTAssertTrue(controller.attach())
    controller.debugSetReducedMotion(false)
    defer { controller.detach() }
    window.orderFront(nil)
    func find<T: NSView>(_ type: T.Type, in view: NSView) -> T? {
      if let result = view as? T { return result }
      return view.subviews.lazy.compactMap { find(type, in: $0) }.first
    }
    let form = try XCTUnwrap(find(RadiusNativeSpaceCreationView.self, in: window.contentView!))
    let plus = try XCTUnwrap(find(RadiusNativeAddSpaceButton.self, in: window.contentView!))
    let dots = try XCTUnwrap(find(RadiusNativeSpacesView.self, in: window.contentView!))
    let canvas = try XCTUnwrap(find(RadiusNativeSpaceCreationCanvasView.self, in: window.contentView!))
    let navigation = try XCTUnwrap(find(RadiusNativeNavigationControlsView.self, in: window.contentView!))
    XCTAssertEqual(geometries.last?.visibleViewportTargetWebContentsIds, [7])
    XCTAssertTrue(canvas.isHidden)
    XCTAssertTrue(form.isHidden)
    XCTAssertFalse(plus.isHidden)
    XCTAssertEqual(plus.frame.maxX, RadiusNativeSidebarBrowserGeometry.address(sidebarWidth: 320).maxX)
    XCTAssertEqual(plus.frame.size, CGSize(width: 28, height: 28))
    XCTAssertEqual(plus.title, "")
    XCTAssertEqual(plus.imagePosition, .imageOnly)
    XCTAssertEqual(plus.accessibilityIdentifier(), "radius.native-shell.add-space")
    dots.layoutSubtreeIfNeeded()
    let originalDots = (dots.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
    originalDots.first?.performClick(nil)
    XCTAssertTrue(form.isHidden, "The selected Space dot is no longer a creation button")
    let plusFrame = plus.frame
    controller.updateAppUpdate(.init(visible: true, enabled: true))
    let update = try XCTUnwrap(find(RadiusNativeAppUpdateControl.self, in: window.contentView!))
    XCTAssertEqual(plus.frame, plusFrame, "Updates never displace the New Space entry point")
    XCTAssertFalse(update.frame.intersects(plus.frame))
    XCTAssertEqual(update.frame.minX, RadiusNativeSpacesLayout.edgeInset)
    XCTAssertEqual(plus.frame.maxX, RadiusNativeSidebarBrowserGeometry.address(sidebarWidth: 320).maxX)
    controller.updateAppUpdate(.init())
    plus.sendAction(plus.action!, to: plus.target)
    let pager = RadiusNativeSpacePageHost.forWindow(window)
    let draftPage = try XCTUnwrap(form.superview as? RadiusNativeSpacePageView)
    let sourcePage = try XCTUnwrap(pager.surface.track.subviews.first { $0 !== draftPage })
    XCTAssertTrue(pager.isAnimating, "The + must use the native Space pager, not reveal the form instantly")
    XCTAssertFalse(sourcePage.isHidden)
    XCTAssertFalse(draftPage.isHidden)
    XCTAssertEqual(pager.position, 0)
    XCTAssertEqual(form.color, "blue", "Inherit the active Space, not a hard-coded purple")
    navigation.debugPerformNavigateBack(); navigation.debugPerformReload()
    XCTAssertTrue(intents.isEmpty, "Creation gates page actions before the first display tick")
    let dockFrame = dots.frame
    controller.update(state: state, animated: false)
    XCTAssertTrue(pager.isAnimating, "Unrelated state echoes must not snap the slide")
    XCTAssertEqual(dots.frame, dockFrame)
    pager.settle()
    dots.layoutSubtreeIfNeeded()
    XCTAssertFalse(form.isHidden)
    if let editor = form.nameField.currentEditor() as? NSTextView {
      XCTAssertEqual(editor.textContainer?.lineFragmentPadding, RadiusNativeSpaceFormGeometry.textInset(for: form.nameField),
        "The measured cell inset must match the live field editor, not just the placeholder")
    }
    XCTAssertFalse(canvas.isHidden)
    XCTAssertEqual(canvas.frame, geometries.last?.browserCardFrame?.cgRect)
    XCTAssertEqual(canvas.layer?.backgroundColor?.alpha, 1)
    XCTAssertEqual(geometries.last?.managedViewportTargetWebContentsIds, [7])
    XCTAssertEqual(geometries.last?.visibleViewportTargetWebContentsIds, [])
    XCTAssertEqual(geometries.last?.spaceCreationActive, true)
    XCTAssertFalse(navigation.debugBackEnabled)
    navigation.debugPerformNavigateBack(); navigation.debugPerformReload()
    XCTAssertTrue(intents.isEmpty, "Page controls must not act on the retained page")
    XCTAssertTrue(intents.isEmpty, "Opening the form must not persist or create anything")
    let draftDots = (dots.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
    XCTAssertEqual(draftDots.count, originalDots.count, "The draft never appears after the saved Spaces")
    XCTAssertTrue(zip(originalDots, draftDots).allSatisfy { $0 === $1 })
    XCTAssertFalse(draftDots.contains { $0.isAccessibilitySelected() })
    XCTAssertEqual(plus.accessibilityValue() as? String, "Creating a Space")
    let draftID = form.draftId
    form.nameField.stringValue = "Keep this draft"
    plus.performClick(nil)
    XCTAssertEqual(form.draftId, draftID)
    XCTAssertEqual(form.nameField.stringValue, "Keep this draft")
    draftDots.first?.performClick(nil)
    XCTAssertEqual(geometries.last?.spaceCreationActive, false, "Cancel responds before its exit animation completes")
    pager.settle()
    XCTAssertTrue(form.isHidden, "Clicking a saved Space leaves the temporary creation surface")
    plus.sendAction(plus.action!, to: plus.target)
    pager.settle()
    XCTAssertEqual(pager.position, 1, "Creation advances to the draft on the right")
    form.layoutSubtreeIfNeeded()
    let formInRoot = form.convert(form.bounds, to: canvas.superview)
    let createInRoot = form.createButton.convert(form.createButton.bounds, to: canvas.superview)
    XCTAssertEqual(formInRoot.minX, 0, accuracy: 0.5)
    XCTAssertEqual(createInRoot.minX, canvas.frame.minX - createInRoot.maxX, accuracy: 0.5,
      "Center the form between the window edge and browser card, including its gutter")
    for picker in [form.profilePicker, form.themePicker] {
      let point = picker.convert(CGPoint(x: picker.bounds.midX, y: picker.bounds.midY), to: window.contentView)
      let receiver = window.contentView!.hitTest(point)
      XCTAssertTrue(receiver === picker,
        "Window hit test must reach \(picker.accessibilityIdentifier() ?? "picker"), not \(String(describing: receiver))")
    }
    func chooseFromVisibleMenu(_ picker: NSPopUpButton, index: Int) throws {
      let menu = try XCTUnwrap(picker.menu)
      let expectedItems = menu.items.map(\.title)
      let observation = MenuObservation()
      let observer = NotificationCenter.default.addObserver(forName: NSMenu.didBeginTrackingNotification,
        object: menu, queue: .main) { _ in
        MainActor.assumeIsolated {
          observation.items = menu.items.map(\.title)
          let timer = Timer(timeInterval: 0.03, repeats: false) { _ in
            MainActor.assumeIsolated {
              menu.performActionForItem(at: index)
              menu.cancelTrackingWithoutAnimation()
            }
          }
          observation.timer = timer
          RunLoop.main.add(timer, forMode: .eventTracking)
          RunLoop.main.add(timer, forMode: .default)
        }
      }
      let watchdog = Timer(timeInterval: 1, repeats: false) { _ in
        MainActor.assumeIsolated { menu.cancelTrackingWithoutAnimation() }
      }
      RunLoop.main.add(watchdog, forMode: .eventTracking)
      RunLoop.main.add(watchdog, forMode: .default)
      defer { NotificationCenter.default.removeObserver(observer); observation.timer?.invalidate(); watchdog.invalidate() }
      let location = picker.convert(.init(x: picker.bounds.midX, y: picker.bounds.midY), to: nil)
      let receiver = try XCTUnwrap(window.contentView!.hitTest(window.contentView!.convert(location, from: nil)))
      // Route through the window's hit test and real native mouseDown/menu
      // tracking, never sendAction or selectItem on the closed picker.
      let event = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: location,
        modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
      receiver.mouseDown(with: event)
      XCTAssertEqual(observation.items, expectedItems, "The native menu actually opened")
      XCTAssertEqual(picker.indexOfSelectedItem, index, "The visible menu item must update the selected value")
    }
    form.nameField.stringValue = "Keep my draft"
    try chooseFromVisibleMenu(form.profilePicker, index: 1)
    XCTAssertEqual(form.profilePicker.selectedItem?.representedObject as? String, "personal")
    XCTAssertEqual(form.profilePicker.text.stringValue, "Personal")
    try chooseFromVisibleMenu(form.themePicker, index: 2)
    XCTAssertEqual(form.color, "green")
    XCTAssertEqual(form.themePicker.text.stringValue, "Theme: Green")
    XCTAssertEqual(form.nameField.stringValue, "Keep my draft")
    XCTAssertTrue(intents.isEmpty, "Picker changes remain local until Create Space is confirmed")
    let info = form.profileInfoButton
    func clickInfo() throws {
      let location = info.convert(.init(x: info.bounds.midX, y: info.bounds.midY), to: nil)
      let hit = try XCTUnwrap(window.contentView!.hitTest(window.contentView!.convert(location, from: nil)))
      XCTAssertTrue(hit === info, "The enlarged info target must receive real pointer input")
      func event(_ type: NSEvent.EventType) throws -> NSEvent {
        try XCTUnwrap(NSEvent.mouseEvent(with: type, location: location, modifierFlags: [],
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
          context: nil, eventNumber: 1, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0))
      }
      NSApplication.shared.postEvent(try event(.leftMouseUp), atStart: true)
      hit.mouseDown(with: try event(.leftMouseDown))
    }
    try clickInfo()
    let help = try XCTUnwrap(form.profileInfoPopover)
    XCTAssertTrue(help.isShown)
    XCTAssertEqual(help.behavior, .transient)
    let helpContent = try XCTUnwrap(help.contentViewController?.view)
    let helpText = helpContent.subviews.compactMap { $0 as? NSTextField }.map(\.stringValue)
    XCTAssertEqual(helpText, ["Profiles and Spaces", RadiusNativeSpaceCreationView.profileInfoText])
    XCTAssertTrue(helpContent.subviews.allSatisfy { helpContent.bounds.contains($0.frame) })
    if let directory = ProcessInfo.processInfo.environment["RADIUS_SPACES_EVIDENCE_DIR"] {
      try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
      // Render the native content directly; NSPopover's material is composed
      // by WindowServer and is not included by cacheDisplay on its frame view.
      let preview = try XCTUnwrap(NSImage(data: helpContent.dataWithPDF(inside: helpContent.bounds)))
      let opaque = NSImage(size: preview.size, flipped: false) { rect in
        NSColor.windowBackgroundColor.setFill(); NSBezierPath(rect: rect).fill()
        preview.draw(in: rect); return true
      }
      let bitmap = try XCTUnwrap(NSBitmapImageRep(data: try XCTUnwrap(opaque.tiffRepresentation)))
      try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to:
        URL(fileURLWithPath: directory).appendingPathComponent("profile-info.png"))
    }
    let escape = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
      timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
      context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
    NSApplication.shared.sendEvent(escape)
    XCTAssertNil(form.profileInfoPopover)
    XCTAssertFalse(help.isShown)
    XCTAssertFalse(form.isHidden, "Escape closes only the help, not the draft")
    XCTAssertEqual(form.nameField.stringValue, "Keep my draft")
    XCTAssertEqual(form.color, "green")
    XCTAssertEqual(form.profilePicker.selectedItem?.representedObject as? String, "personal")
    try clickInfo()
    XCTAssertTrue(form.profileInfoPopover?.isShown == true)
    try clickInfo()
    XCTAssertNil(form.profileInfoPopover, "Repeated clicks toggle one help popover")
    try clickInfo()
    let outside = canvas.convert(.init(x: canvas.bounds.midX, y: canvas.bounds.midY), to: nil)
    for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
      NSApplication.shared.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(with: type, location: outside,
        modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
        context: nil, eventNumber: 2, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0)))
    }
    XCTAssertNil(form.profileInfoPopover, "Clicking outside dismisses help")
    XCTAssertFalse(form.isHidden)
    XCTAssertTrue(intents.isEmpty)
    try clickInfo()
    form.cancelButton.sendAction(form.cancelButton.action!, to: form.cancelButton.target)
    XCTAssertNil(form.profileInfoPopover, "Leaving the draft closes help before the exit animation")
    XCTAssertTrue(pager.isAnimating)
    XCTAssertEqual((sourcePage.layer?.sublayerTransform.m41 ?? 0)
      + (pager.surface.track.layer?.sublayerTransform.m41 ?? 0), -pager.surface.bounds.width,
      "Cancel returns toward the original Space on the left")
    XCTAssertFalse(form.isHidden, "The outgoing form remains mounted while sliding away")
    let cancelledDraft = form.draftId
    plus.sendAction(plus.action!, to: plus.target)
    XCTAssertNotEqual(form.draftId, cancelledDraft)
    pager.settle()
    XCTAssertFalse(form.isHidden, "An interrupted exit must not hide the reopened draft")
    XCTAssertTrue(form.superview === draftPage)
    XCTAssertTrue(draftPage.isDescendant(of: pager.surface.track))
    form.cancelButton.sendAction(form.cancelButton.action!, to: form.cancelButton.target)
    controller.debugSetReducedMotion(true)
    XCTAssertFalse(pager.isAnimating, "Reduced Motion settles in-flight creation without delayed cleanup")
    dots.layoutSubtreeIfNeeded()
    XCTAssertTrue(form.isHidden)
    XCTAssertTrue(canvas.isHidden)
    XCTAssertEqual(geometries.last?.visibleViewportTargetWebContentsIds, [7])
    XCTAssertEqual(geometries.last?.spaceCreationActive, false)
    XCTAssertTrue(navigation.debugBackEnabled)
    XCTAssertTrue(intents.isEmpty)
    XCTAssertEqual((dots.accessibilityChildren() ?? []).count, 1)
    state = makeState(requestId: 1)
    controller.update(state: state, animated: false)
    XCTAssertFalse(form.isHidden, "Add Space in the application menu uses the same draft")
    let initialCanvasColor = canvas.layer?.backgroundColor
    form.themePicker.selectItem(at: 2) // Green, distinct from the inherited Blue.
    form.themePicker.sendAction(form.themePicker.action!, to: form.themePicker.target)
    XCTAssertEqual(form.color, "green")
    XCTAssertNotEqual(canvas.layer?.backgroundColor, initialCanvasColor)
    XCTAssertTrue(intents.isEmpty, "Theme preview must not persist or mutate the previous Space")
    if let directory = ProcessInfo.processInfo.environment["RADIUS_SPACES_EVIDENCE_DIR"] {
      try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
      form.themePicker.selectItem(at: 3) // Capture the inherited Blue theme from the design reference.
      form.themePicker.sendAction(form.themePicker.action!, to: form.themePicker.target)
      for dark in [false, true] {
        state = makeState(requestId: 1, dark: dark); controller.update(state: state, animated: false)
        let sidebar = try XCTUnwrap(form.superview)
        sidebar.layoutSubtreeIfNeeded(); sidebar.displayIfNeeded()
        let bitmap = try XCTUnwrap(sidebar.bitmapImageRepForCachingDisplay(in: sidebar.bounds))
        sidebar.cacheDisplay(in: sidebar.bounds, to: bitmap)
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to:
          URL(fileURLWithPath: directory).appendingPathComponent(dark ? "space-creation-dark.png" : "space-creation-light.png"))
        let whole = window.contentView!
        whole.layoutSubtreeIfNeeded(); whole.displayIfNeeded()
        let full = try XCTUnwrap(whole.bitmapImageRepForCachingDisplay(in: whole.bounds))
        whole.cacheDisplay(in: whole.bounds, to: full)
        try XCTUnwrap(full.representation(using: .png, properties: [:])).write(to:
          URL(fileURLWithPath: directory).appendingPathComponent(dark ? "space-canvas-dark.png" : "space-canvas-light.png"))
        let body = try XCTUnwrap(form.bodyScroll.documentView)
        let formTop = try XCTUnwrap(form.nameField.superview).frame.minY - RadiusNativeSpaceFormGeometry.gap
        let crop = CGRect(x: 0, y: formTop, width: body.bounds.width,
          height: form.themePicker.frame.maxY - formTop + RadiusNativeSpaceFormGeometry.gap)
        // Crop the composed window, not a transparent layer-backed subtree.
        let local = body.convert(crop, to: whole)
        let scale = CGFloat(full.pixelsWide) / whole.bounds.width
        let pixels = CGRect(x: local.minX * scale,
          y: (whole.isFlipped ? local.minY : whole.bounds.height - local.maxY) * scale,
          width: local.width * scale, height: local.height * scale)
        let rows = NSBitmapImageRep(cgImage: try XCTUnwrap(full.cgImage?.cropping(to: pixels)))
        try XCTUnwrap(rows.representation(using: .png, properties: [:])).write(to:
          URL(fileURLWithPath: directory).appendingPathComponent(dark ? "form-rows-dark.png" : "form-rows-light.png"))
      }
      window.setContentSize(.init(width: 900, height: 420))
      window.contentView!.layoutSubtreeIfNeeded()
      XCTAssertGreaterThan(form.bodyScroll.documentView!.frame.height, form.bodyScroll.bounds.height)
      XCTAssertTrue(form.bounds.contains(form.createButton.frame))
      XCTAssertTrue(form.bounds.contains(form.cancelButton.frame))
      let sidebar = try XCTUnwrap(form.superview)
      let compact = try XCTUnwrap(sidebar.bitmapImageRepForCachingDisplay(in: sidebar.bounds))
      sidebar.cacheDisplay(in: sidebar.bounds, to: compact)
      try XCTUnwrap(compact.representation(using: .png, properties: [:])).write(to:
        URL(fileURLWithPath: directory).appendingPathComponent("space-creation-overflow.png"))
    }
    form.nameField.stringValue = "Research"
    form.controlTextDidChange(.init(name: NSControl.textDidChangeNotification))
    form.createButton.performClick(nil)
    XCTAssertFalse(plus.isEnabled, "Cannot restart a draft during confirmed creation")
    let command = try XCTUnwrap(intents.last)
    XCTAssertEqual(command["action"] as? String, "create-space")
    XCTAssertEqual(command["profileId"] as? String, "work")
    XCTAssertEqual(command["name"] as? String, "Research")
    let result: [String: Any] = ["protocolVersion": command["protocolVersion"]!, "shellId": state.shellId,
      "commandId": command["commandId"]!, "sourceRevision": command["sourceRevision"]!,
      "sourceNativeRevision": command["sourceNativeRevision"]!,
      "sourceNativeLayoutRevision": command["sourceNativeLayoutRevision"]!, "status": "accepted"]
    XCTAssertTrue(controller.acknowledge(commandResult: try JSONDecoder().decode(RadiusNativeShellCommandResult.self,
      from: JSONSerialization.data(withJSONObject: result))))
    XCTAssertTrue(form.isHidden)
    XCTAssertTrue(plus.isEnabled)
    controller.update(state: state, animated: false)
    XCTAssertTrue(form.isHidden, "An acknowledged draft must not reopen from an old request counter")
    state = makeState(requestId: 2, dark: true)
    controller.update(state: state, animated: false)
    pager.settle()
    // Restore a tall viewport after the overflow evidence case.
    window.setContentSize(.init(width: 900, height: 1000))
    window.contentView!.layoutSubtreeIfNeeded()
    XCTAssertTrue(info.accessibilityPerformPress(), "Help supports the native accessibility press action")
    let darkHelp = try XCTUnwrap(form.profileInfoPopover)
    XCTAssertTrue(darkHelp.isShown)
    XCTAssertEqual(darkHelp.appearance?.name, .darkAqua)
    controller.detach()
    XCTAssertFalse(darkHelp.isShown, "Detaching the shell must close help and remove its event monitor")
    XCTAssertNil(form.profileInfoPopover)
    XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
  }
}
