import AppKit
import QuartzCore
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativePageExtensionsHoverTests: XCTestCase {
  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }
  private func view(_ id: String, in root: NSView) throws -> NSView {
    try XCTUnwrap(descendants(root).first { $0.accessibilityIdentifier() == "radius.page-actions.\(id)" })
  }
  private func event(_ type: NSEvent.EventType) throws -> NSEvent {
    try XCTUnwrap(NSEvent.enterExitEvent(with: type, location: .zero, modifierFlags: [],
      timestamp: 0, windowNumber: 0, context: nil, eventNumber: 1, trackingNumber: 1, userData: nil))
  }
  private func fixture(count: Int = 0, dark: Bool = false,
    _ body: (NSView, RadiusNativePageExtensionsSection, NSButton, NSWindow) throws -> Void) throws {
    let menu = RadiusNativeSidebarPageActions()
    let content = menu.makeContent(presentation: .init(enabled: true, targetWebContentsId: 1,
      extensionActions: (0..<count).map { .init(extensionId: "ext-\($0)", title: "Extension \($0)") }),
      dark: dark, onAction: { _ in })
    let window = NSWindow(contentRect: content.view.bounds, styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false; window.contentView = content.view
    defer { menu.dismiss(); window.close() }
    content.view.layoutSubtreeIfNeeded()
    let section = try XCTUnwrap(view("extensions-section", in: content.view) as? RadiusNativePageExtensionsSection)
    let manage = try XCTUnwrap(view("manage-extensions", in: content.view) as? NSButton)
    try body(content.view, section, manage, window)
    XCTAssertFalse(window.isVisible, "Tests must not open a window or use global input")
  }

  func testWholeSectionHoverRevealsManageWithoutMovingAnyContent() throws {
    for count in [0, 9] {
      for dark in [false, true] {
        try fixture(count: count, dark: dark) { root, section, manage, _ in
          let frames = descendants(root).map(\.frame)
          let rootSize = root.frame.size
          XCTAssertEqual(manage.alphaValue, 0)
          XCTAssertFalse(manage.isHidden)
          XCTAssertEqual(manage.accessibilityLabel(), "Manage Extensions…")
          let heading = try view("heading.extensions", in: root)
          let grid = try view("extensions", in: root)
          // NSTextField's frame includes a 2pt invisible alignment outset.
          let headingContent = section.convert(heading.alignmentRect(forFrame: heading.frame), from: heading.superview)
          XCTAssertTrue(section.bounds.contains(headingContent))
          XCTAssertTrue(section.bounds.contains(grid.convert(grid.bounds, to: section)))
          XCTAssertEqual(section.frame.width, 220)
          section.updateTrackingAreas()
          XCTAssertTrue(section.trackingAreas.contains { $0.options.contains([.mouseEnteredAndExited, .inVisibleRect, .activeAlways]) })
          section.mouseEntered(with: try event(.mouseEntered))
          XCTAssertEqual(manage.alphaValue, 1)
          // Leaving a child tile or crossing a row gap is not leaving the section.
          let add = try XCTUnwrap(view("add-extension", in: root) as? NSButton)
          add.mouseEntered(with: try event(.mouseEntered)); add.mouseExited(with: try event(.mouseExited))
          manage.mouseEntered(with: try event(.mouseEntered))
          XCTAssertEqual(manage.alphaValue, 1)
          root.layoutSubtreeIfNeeded()
          XCTAssertEqual(descendants(root).map(\.frame), frames)
          XCTAssertEqual(root.frame.size, rootSize)
          let headerFrame = manage.convert(manage.bounds, to: root)
          let gridFrame = grid.convert(grid.bounds, to: root)
          XCTAssertEqual(headerFrame.maxX, gridFrame.minX + 220, accuracy: 1)
          try image(root, name: "extensions-hover-\(count)-\(dark ? "dark" : "light")", dark: dark)
          manage.mouseExited(with: try event(.mouseExited))
          try image(root, name: "extensions-section-hover-\(count)-\(dark ? "dark" : "light")", dark: dark)
          section.mouseExited(with: try event(.mouseExited))
          XCTAssertEqual(manage.alphaValue, 0)
          try image(root, name: "extensions-idle-\(count)-\(dark ? "dark" : "light")", dark: dark)
        }
      }
    }
  }

  func testKeyboardFocusRevealsManageAndOutlastsPointerExit() throws {
    try fixture(count: 1) { root, section, manage, window in
      XCTAssertTrue(manage.acceptsFirstResponder)
      XCTAssertTrue(window.makeFirstResponder(manage))
      XCTAssertEqual(manage.alphaValue, 1)
      section.mouseEntered(with: try event(.mouseEntered))
      section.mouseExited(with: try event(.mouseExited))
      XCTAssertEqual(manage.alphaValue, 1, "Pointer exit must not conceal the keyboard-focused action")
      let tile = try view("extension.ext-0", in: root)
      XCTAssertTrue(window.makeFirstResponder(tile))
      XCTAssertEqual(manage.alphaValue, 1, "Focus anywhere in Extensions reveals its header action")
      let quick = try view("quick", in: root)
      let share = try XCTUnwrap(descendants(quick).first { $0 is NSButton })
      XCTAssertTrue(window.makeFirstResponder(share))
      XCTAssertEqual(manage.alphaValue, 0)
    }
  }

  func testManageHoverAndPressOnlyEmphasizeTextWithoutABackground() throws {
    for dark in [false, true] {
      try fixture(dark: dark) { root, section, manage, window in
        section.mouseEntered(with: try event(.mouseEntered))
        let frame = manage.frame
        let font = manage.font
        let titleSize = manage.attributedTitle.size()
        func titleColor() throws -> NSColor {
          try XCTUnwrap(manage.attributedTitle.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor)
        }
        func assertNoBackground(file: StaticString = #filePath, line: UInt = #line) {
          XCTAssertEqual(manage.layer?.backgroundColor?.alpha, 0, file: file, line: line)
          XCTAssertEqual(manage.layer?.borderWidth, 0, file: file, line: line)
          XCTAssertEqual(manage.layer?.shadowOpacity, 0, file: file, line: line)
        }
        XCTAssertEqual(try titleColor(), .secondaryLabelColor)
        assertNoBackground()
        manage.layer?.speed = 0
        manage.mouseEntered(with: try event(.mouseEntered))
        XCTAssertEqual(try titleColor(), .labelColor)
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
          let transition = try XCTUnwrap(manage.layer?.animation(forKey: kCATransition) as? CATransition)
          XCTAssertEqual(transition.type, .fade)
          XCTAssertEqual(transition.duration, RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000)
        } else {
          XCTAssertNil(manage.layer?.animation(forKey: kCATransition))
        }
        assertNoBackground()
        manage.highlight(true)
        XCTAssertEqual(try titleColor(), .labelColor)
        assertNoBackground()
        manage.highlight(false)
        manage.mouseExited(with: try event(.mouseExited))
        XCTAssertEqual(try titleColor(), .secondaryLabelColor)
        assertNoBackground()
        XCTAssertTrue(window.makeFirstResponder(manage))
        XCTAssertEqual(try titleColor(), .labelColor, "Keyboard focus gets the same text emphasis")
        assertNoBackground()
        XCTAssertTrue(window.makeFirstResponder(nil))
        XCTAssertEqual(try titleColor(), .secondaryLabelColor)
        manage.isEnabled = false
        XCTAssertNil(manage.layer?.animation(forKey: kCATransition))
        manage.mouseEntered(with: try event(.mouseEntered))
        XCTAssertEqual(try titleColor(), .disabledControlTextColor)
        assertNoBackground()
        manage.isEnabled = true
        XCTAssertEqual(try titleColor(), .secondaryLabelColor, "Disabled controls cannot retain a synthetic hover")
        manage.mouseEntered(with: try event(.mouseEntered))
        XCTAssertEqual(try titleColor(), .labelColor)
        assertNoBackground()
        root.layoutSubtreeIfNeeded()
        XCTAssertEqual(manage.frame, frame)
        XCTAssertEqual(manage.font, font)
        XCTAssertEqual(manage.attributedTitle.size(), titleSize)
        XCTAssertEqual(manage.alignment, .right)
        XCTAssertTrue(manage.hitTest(CGPoint(x: frame.midX, y: frame.midY)) === manage)
      }
    }
  }

  func testManageAndPlusDispatchTheExistingManagementActionExactlyOnce() throws {
    for id in ["manage-extensions", "add-extension"] {
      let menu = RadiusNativeSidebarPageActions()
      var actions: [RadiusNativeSidebarPageAction] = []
      var closes = 0
      let content = menu.makeContent(presentation: .init(enabled: true, targetWebContentsId: 1),
        dark: false, onAction: { actions.append($0) }, onClose: { closes += 1 })
      let section = try XCTUnwrap(view("extensions-section", in: content.view) as? RadiusNativePageExtensionsSection)
      section.mouseEntered(with: try event(.mouseEntered))
      let button = try XCTUnwrap(view(id, in: content.view) as? NSButton)
      button.performClick(nil); button.performClick(nil); menu.dismiss()
      XCTAssertEqual(actions, [.manageExtensions])
      XCTAssertEqual(closes, 1)
    }
  }

  func testReplacementStartsConcealedAndRejectsStaleManageClick() throws {
    let menu = RadiusNativeSidebarPageActions()
    var actions: [RadiusNativeSidebarPageAction] = []
    let presentation = RadiusNativeSinglePaneLayout(enabled: true, targetWebContentsId: 1)
    let old = menu.makeContent(presentation: presentation, dark: false, onAction: { actions.append($0) })
    let oldSection = try XCTUnwrap(view("extensions-section", in: old.view) as? RadiusNativePageExtensionsSection)
    oldSection.mouseEntered(with: try event(.mouseEntered))
    let oldManage = try XCTUnwrap(view("manage-extensions", in: old.view) as? NSButton)
    let next = menu.makeContent(presentation: presentation, dark: false, onAction: { actions.append($0) })
    XCTAssertEqual(try view("manage-extensions", in: next.view).alphaValue, 0)
    oldManage.performClick(nil)
    XCTAssertTrue(actions.isEmpty)
    menu.dismiss()
  }

  private func image(_ root: NSView, name: String, dark: Bool) throws {
    guard let directory = ProcessInfo.processInfo.environment["RADIUS_SIDEBAR_BROWSER_IMAGES"] else { return }
    root.layer?.backgroundColor = NSColor(calibratedWhite: dark ? 0.15 : 0.94, alpha: 1).cgColor
    let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
      pixelsWide: Int(root.bounds.width * 2), pixelsHigh: Int(root.bounds.height * 2),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    bitmap.size = root.bounds.size
    root.cacheDisplay(in: root.bounds, to: bitmap)
    try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
    try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
      .write(to: URL(fileURLWithPath: directory).appendingPathComponent(name + ".png"))
  }
}
