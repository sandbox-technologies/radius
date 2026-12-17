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

  func testPlusAndMenuCreateImmediatelyOncePerRequest() throws {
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
    func acknowledge(_ command: [String: Any], status: String) throws -> Bool {
      let result: [String: Any] = ["protocolVersion": command["protocolVersion"]!, "shellId": state.shellId,
        "commandId": command["commandId"]!, "sourceRevision": command["sourceRevision"]!,
        "sourceNativeRevision": command["sourceNativeRevision"]!,
        "sourceNativeLayoutRevision": command["sourceNativeLayoutRevision"]!, "status": status]
      return controller.acknowledge(commandResult: try JSONDecoder().decode(RadiusNativeShellCommandResult.self,
        from: JSONSerialization.data(withJSONObject: result)))
    }
    plus.sendAction(plus.action!, to: plus.target)
    let first = try XCTUnwrap(intents.last)
    XCTAssertEqual(first["action"] as? String, "create-space")
    let name = try XCTUnwrap(first["name"] as? String)
    XCTAssertEqual(name.split(separator: " ").count, 2)
    XCTAssertNotEqual(name, "New Space")
    XCTAssertEqual(first["profileId"] as? String, "work")
    XCTAssertTrue(form.isHidden)
    plus.sendAction(plus.action!, to: plus.target)
    XCTAssertEqual(intents.count, 1)
    XCTAssertTrue(try acknowledge(first, status: "accepted"))
    let next = RadiusNativeBrowserShellState(revision: 2, shellId: state.shellId,
      spaces: [.init(id: "work", name: name.uppercased(), color: "#7DAFEF", active: true)],
      spaceCreation: .init(profileId: "work", requestId: 1, profiles: options.profiles), sidebarWidth: 320)
    controller.update(state: next, animated: false)
    controller.update(state: next, animated: false)
    XCTAssertEqual(intents.count, 2)
    XCTAssertNotEqual(try XCTUnwrap(intents.last?["name"] as? String).lowercased(), name.lowercased())
    XCTAssertTrue(form.isHidden)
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

  func testOverdragCreatesSpaceOnlyAfterHeldReleaseAndConsumesItsMomentum() throws {
    guard let displayID = ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init) else {
      throw XCTSkip("Run under macos-virtual-display-lab for native overdrag routing")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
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
    XCTAssertTrue(form.isHidden)
    let edgeFrame = pager.creationEdge.convert(pager.creationEdge.bounds, to: canvas)
    let cardFrame = try XCTUnwrap(geometries.last?.browserCardFrame?.cgRect)
    XCTAssertEqual(edgeFrame.maxX, cardFrame.minX, accuracy: 0.001,
      "The glow reaches the page boundary, including the sidebar's trailing gutter")
    try captureSidebar("armed-edge")
    XCTAssertNil(send(phase: .ended, time: 6.2))
    XCTAssertTrue(form.isHidden)
    XCTAssertEqual(intents.last?["action"] as? String, "create-space")
    for (phase, time) in [(NSEvent.Phase.began, 6.21), (.changed, 6.3), (.ended, 6.4)] {
      XCTAssertNil(send(-200, phase: [], momentum: phase, time: time))
    }
    XCTAssertEqual(intents.filter { $0["action"] as? String == "create-space" }.count, 1)
  }
}
