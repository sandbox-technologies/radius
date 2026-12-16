import AppKit
import QuartzCore
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativePageSiteControlsTests: XCTestCase {
  private func rows(_ view: NSView) -> [RadiusNativeSiteControlButton] {
    view.subviews.flatMap { child in (child as? RadiusNativeSiteControlButton).map { [$0] } ?? rows(child) }
  }

  func testLoadingRowsUpdateInPlaceWithAccessibleRealState() throws {
    let menu = RadiusNativeSidebarPageActions()
    let content = menu.makeContent(presentation: .init(enabled: true, targetWebContentsId: 11),
      dark: false, url: "https://example.com/watch", onAction: { _ in })
    let buttons = rows(content.view)
    XCTAssertEqual(buttons.map(\.rowTitle), ["Block ads and trackers", "Automatic Picture in Picture"])
    XCTAssertTrue(buttons.allSatisfy { !$0.isEnabled && $0.detail == "Loading…" })
    menu.updateSiteControls(.init(adsBlocked: true, autoPip: false, developerMode: true))
    XCTAssertEqual(buttons.map { $0.accessibilityValue() as? String }, ["On", "Off for example.com"])
    XCTAssertTrue(buttons.allSatisfy(\.isEnabled))
    XCTAssertTrue(rows(content.view).first === buttons.first)
    menu.updateSiteControls(.init(adsBlocked: nil, autoPip: true, developerMode: false))
    XCTAssertFalse(buttons[0].isEnabled)
    XCTAssertEqual(buttons[0].detail, "Unavailable")
  }

  func testEachSiteControlDispatchesExactlyOnceAndOldButtonsCannotDispatch() throws {
    for (index, command) in [RadiusNativePageSiteControlCommand.toggleAds, .toggleAutoPip].enumerated() {
      let menu = RadiusNativeSidebarPageActions()
      var actions: [RadiusNativeSidebarPageAction] = []
      var closed = 0
      let content = menu.makeContent(presentation: .init(enabled: true, targetWebContentsId: 11),
        dark: false, url: "http://localhost:3000/", siteControls: .init(adsBlocked: true, autoPip: true, developerMode: false),
        onAction: { actions.append($0) }, onClose: { closed += 1 })
      let firstSession = menu.sessionId
      let button = rows(content.view)[index]
      button.performClick(nil); button.performClick(nil)
      XCTAssertEqual(actions, [.siteControl(command)])
      XCTAssertEqual(closed, 0, "Toggles must not dismiss the card")
      XCTAssertEqual(menu.sessionId, firstSession)
      XCTAssertTrue(rows(content.view).allSatisfy { !$0.isEnabled }, "Wait for authoritative readback before another toggle")
      menu.updateSiteControls(.init(adsBlocked: false, autoPip: false, developerMode: false))
      XCTAssertEqual(button.detail, command == .toggleAds ? "Off" : "Off for localhost")
      button.performClick(nil)
      XCTAssertEqual(actions, [.siteControl(command), .siteControl(command)])
      _ = menu.makeContent(presentation: .init(enabled: true, targetWebContentsId: 11),
        dark: true, url: "http://localhost:3000/", onAction: { actions.append($0) })
      XCTAssertNotEqual(menu.sessionId, firstSession)
      button.performClick(nil)
      XCTAssertEqual(actions, [.siteControl(command), .siteControl(command)])
      XCTAssertEqual(closed, 1)
    }
  }

  func testKeyboardTraversesCardAndActivatesSiteControl() throws {
    let menu = RadiusNativeSidebarPageActions()
    var actions: [RadiusNativeSidebarPageAction] = []
    var closed = false
    let content = menu.makeContent(presentation: .init(enabled: true, targetWebContentsId: 1,
      extensionActions: [.init(extensionId: "example", title: "Example")]),
      dark: false, maxHeight: 120, url: "https://example.com",
      siteControls: .init(adsBlocked: true, autoPip: true, developerMode: false),
      onAction: { actions.append($0) }, onClose: { closed = true })
    let window = NSWindow(contentRect: content.view.bounds, styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    window.contentView = content.view
    content.view.layoutSubtreeIfNeeded()
    XCTAssertTrue(window.makeFirstResponder(content.view))
    func press(_ key: UInt16, shift: Bool = false) throws {
      let event = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: shift ? [.shift] : [],
        timestamp: 0, windowNumber: window.windowNumber, context: nil, characters: "", charactersIgnoringModifiers: "",
        isARepeat: false, keyCode: key))
      window.firstResponder?.keyDown(with: event)
    }
    for title in ["Share", "Copy Link", "Split", "Manage", "Example", "Manage Extensions…"] {
      try press(48)
      let button = try XCTUnwrap(window.firstResponder as? NSButton)
      XCTAssertEqual(button.title, title)
      if button.imagePosition == .imageOnly {
        XCTAssertEqual(button.focusRingType, .none)
        XCTAssertEqual(button.contentTintColor, .controlAccentColor)
        XCTAssertLessThanOrEqual(button.layer?.borderWidth ?? 0, 0.5)
      }
    }
    let controls = rows(content.view)
    try press(125)
    XCTAssertTrue(window.firstResponder === controls[0])
    try press(124)
    XCTAssertTrue(window.firstResponder === controls[1])
    try press(48)
    XCTAssertEqual((window.firstResponder as? NSButton)?.title, "Share")
    try press(48, shift: true)
    try press(36)
    XCTAssertEqual(actions, [.siteControl(.toggleAutoPip)])
    XCTAssertFalse(closed)
    try press(53)
    XCTAssertTrue(closed)
  }

  func testInternalPagesHaveNoSiteToggles() {
    for url in ["", "radius://chat/", "file:///tmp/page.html", "chrome://settings/"] {
      let menu = RadiusNativeSidebarPageActions()
      let content = menu.makeContent(presentation: .init(enabled: true, targetWebContentsId: 11),
        dark: false, url: url, onAction: { _ in })
      XCTAssertTrue(rows(content.view).isEmpty)
      XCTAssertEqual(content.view.frame.width, 244)
    }
  }

  func testCardLayoutAndOptionalLightDarkRenders() throws {
    for dark in [false, true] {
      let menu = RadiusNativeSidebarPageActions()
      let content = menu.makeContent(presentation: .init(enabled: true, targetWebContentsId: 11,
        extensionActions: [.init(extensionId: "example", title: "Example Extension")],
        bookmarkActionVisible: true, bookmarkActionEnabled: true), dark: dark,
        url: "https://monkeytype.com/", siteControls: .init(adsBlocked: true, autoPip: true, developerMode: false), onAction: { _ in })
      let root = content.view
      root.wantsLayer = true
      root.layer?.backgroundColor = (dark ? NSColor(calibratedWhite: 0.16, alpha: 1) : NSColor(calibratedWhite: 0.98, alpha: 1)).cgColor
      let window = NSWindow(contentRect: root.bounds, styleMask: [.borderless], backing: .buffered, defer: true)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      window.contentView = root
      root.layoutSubtreeIfNeeded()
      XCTAssertEqual(root.frame.width, 244)
      XCTAssertLessThan(root.frame.height, 243)
      XCTAssertEqual(rows(root).count, 2, "Only ad blocking and automatic PiP belong in the site popup")
      for row in rows(root) {
        XCTAssertNotNil(NSImage(systemSymbolName: row.symbol, accessibilityDescription: nil))
        XCTAssertNotNil(NSImage(systemSymbolName: row.selectedSymbol, accessibilityDescription: nil))
        XCTAssertNotEqual(row.symbol, row.selectedSymbol)
        XCTAssertTrue(root.bounds.contains(row.convert(row.bounds, to: root)))
        XCTAssertEqual(row.frame.height, 36)
        XCTAssertEqual(row.accessibilityLabel(), row.rowTitle)
        let titleWidth = (row.rowTitle as NSString).size(withAttributes: [.font: RadiusNativePageControlMetrics.titleFont]).width
        XCTAssertLessThanOrEqual(titleWidth, row.bounds.width - RadiusNativePageControlMetrics.textLeading - RadiusNativePageControlMetrics.rowPadding,
          "The full setting title must fit without widening Radius's card")
        let iconLayers = try XCTUnwrap(row.layer?.sublayers)
        for icon in iconLayers {
          XCTAssertEqual(icon.frame.minX, 6, "Circle needs breathing room inside the hover background")
          XCTAssertEqual(icon.frame.minY, 6)
          XCTAssertEqual(row.bounds.maxY - icon.frame.maxY, 6)
          XCTAssertEqual(RadiusNativePageControlMetrics.textLeading - icon.frame.maxX, 8)
        }
        let frame = row.frame
        let entered = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero,
          modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil,
          eventNumber: 0, trackingNumber: 0, userData: nil))
        row.mouseEntered(with: entered)
        let hoverBackground = row.layer?.backgroundColor
        row.layer?.removeAnimation(forKey: "toolbar-hover")
        row.highlight(true)
        let pressed = try XCTUnwrap(NSColor(cgColor: try XCTUnwrap(row.layer?.backgroundColor))?.usingColorSpace(.sRGB))
        XCTAssertEqual(pressed.redComponent, dark ? 1 : 0, accuracy: 0.001)
        XCTAssertEqual(pressed.greenComponent, pressed.redComponent, accuracy: 0.001)
        XCTAssertEqual(pressed.blueComponent, pressed.redComponent, accuracy: 0.001)
        XCTAssertEqual(pressed.alphaComponent, dark ? 0.12 : 0.08, accuracy: 0.001)
        XCTAssertEqual(row.layer?.backgroundColor, hoverBackground, "Mouse-down must not darken the row")
        XCTAssertEqual((row.cell as? NSButtonCell)?.highlightsBy, [])
        row.highlight(false)
        row.isEnabled = false
        let pointer = row.convert(NSPoint(x: row.bounds.midX, y: row.bounds.midY), to: nil)
        XCTAssertTrue(RadiusNativeSidebarPointer.contains(pointer, in: row), "Pending rows retain their pointer target")
        row.reconcileSidebarPointerHover(at: pointer)
        XCTAssertEqual(row.layer?.backgroundColor, hoverBackground, "Pending readback must retain hover")
        row.configure(value: false)
        XCTAssertEqual(row.layer?.backgroundColor, hoverBackground, "Readback must not flash the row")
        XCTAssertNil(row.layer?.animation(forKey: "toolbar-hover"), "Clicks must not start a background transition")
        row.isEnabled = false
        let exited = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseExited, location: .zero,
          modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil,
          eventNumber: 0, trackingNumber: 0, userData: nil))
        row.mouseExited(with: exited)
        XCTAssertEqual(NSColor(cgColor: try XCTUnwrap(row.layer?.backgroundColor))?.alphaComponent, 0)
        row.configure(value: true)
        XCTAssertEqual(NSColor(cgColor: try XCTUnwrap(row.layer?.backgroundColor))?.alphaComponent, 0,
          "Readback after pointer exit must not restore stale hover")
        XCTAssertEqual(row.frame, frame, "Feedback must not resize the target")
        XCTAssertTrue(iconLayers.allSatisfy { $0.frame.minX == 6 }, "Toggle and hover must preserve padding")
      }
      let scroll = try XCTUnwrap(root.subviews.first as? NSScrollView)
      let stack = try XCTUnwrap(scroll.documentView?.subviews.first as? NSStackView)
      let quick = try XCTUnwrap(stack.arrangedSubviews.first as? NSStackView)
      for button in quick.arrangedSubviews {
        XCTAssertEqual(button.frame.size, CGSize(width: 49, height: 36))
      }
      if let directory = ProcessInfo.processInfo.environment["RADIUS_SITE_CONTROLS_RENDER_DIR"] {
        XCTAssertTrue(window.makeFirstResponder(quick.arrangedSubviews.first))
        try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
        let bitmap = try XCTUnwrap(root.bitmapImageRepForCachingDisplay(in: root.bounds))
        root.cacheDisplay(in: root.bounds, to: bitmap)
        let data = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: directory).appendingPathComponent(dark ? "site-controls-dark.png" : "site-controls-light.png"))
      }
      XCTAssertFalse(window.isVisible)
    }
  }

  func testIconCrossfadeUsesSharedTimingWithoutAnimatingTheRow() throws {
    let button = RadiusNativeSiteControlButton(title: "Block ads and trackers", symbol: "shield", selectedSymbol: "checkmark.shield")
    let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 220, height: 36),
      styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    window.contentView = button
    button.layoutSubtreeIfNeeded()
    let icons = try XCTUnwrap(button.layer?.sublayers)
    XCTAssertEqual(icons.count, 2)
    XCTAssertTrue(icons.allSatisfy { $0.contents != nil })
    button.configure(value: true)
    XCTAssertTrue(icons.allSatisfy { ($0.animationKeys() ?? []).isEmpty }, "Initial state must not animate")
    XCTAssertEqual(icons.map(\.opacity), [0, 1])
    let frame = button.frame
    let iconFrames = icons.map(\.frame)
    for enabled in [false, true, false] {
      button.configure(value: enabled)
      XCTAssertEqual(button.detail, enabled ? "On" : "Off")
      XCTAssertEqual(icons.map(\.opacity), enabled ? [0, 1] : [1, 0])
      if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
        for icon in icons {
          let fade = try XCTUnwrap(icon.animation(forKey: "radius.site-control.icon-opacity") as? CABasicAnimation)
          XCTAssertEqual(fade.duration, RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000)
          XCTAssertEqual(fade.keyPath, "opacity")
          XCTAssertEqual(icon.animationKeys()?.count, 1, "Rapid reversal replaces rather than stacks transitions")
        }
      }
      XCTAssertEqual(button.frame, frame)
      XCTAssertEqual(icons.map(\.frame), iconFrames)
      XCTAssertTrue((button.layer?.animationKeys() ?? []).isEmpty, "Don't animate text or the row")
    }
    button.interactionReducedMotion = true
    XCTAssertTrue(icons.allSatisfy { ($0.animationKeys() ?? []).isEmpty })
    button.configure(value: true)
    XCTAssertEqual(icons.map(\.opacity), [0, 1])
    XCTAssertTrue(icons.allSatisfy { ($0.animationKeys() ?? []).isEmpty }, "Reduced Motion swaps immediately")
    button.interactionReducedMotion = false
    button.configure(value: false)
    window.contentView = nil
    XCTAssertTrue(icons.allSatisfy { ($0.animationKeys() ?? []).isEmpty }, "Detaching must clean up immediately")
  }

  func testUnavailableAndRepeatedReadbackDoNotInventAnIconToggle() throws {
    let button = RadiusNativeSiteControlButton(title: "Automatic Picture in Picture", symbol: "pip", selectedSymbol: "pip.fill")
    button.configure(value: nil)
    button.configure(value: false)
    button.configure(value: false)
    XCTAssertEqual(button.detail, "Off")
    let icons = try XCTUnwrap(button.layer?.sublayers)
    XCTAssertTrue(icons.allSatisfy { ($0.animationKeys() ?? []).isEmpty })
    button.configure(value: nil)
    XCTAssertFalse(button.isEnabled)
    XCTAssertEqual(button.detail, "Unavailable")
    XCTAssertEqual(icons.map(\.opacity), [1, 0])
  }
}
