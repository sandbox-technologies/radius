import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativePageActionLayoutTests: XCTestCase {
  private func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
  private func view(_ id: String, in root: NSView) throws -> NSView {
    try XCTUnwrap(descendants(root).first { $0.accessibilityIdentifier() == id })
  }
  private func fixture(extensions: [RadiusNativeExtensionAction] = [], dark: Bool = false,
    _ body: (NSView) throws -> Void) throws {
    let session = RadiusNativeSidebarPageActions()
    let content = session.makeContent(presentation: .init(enabled: true, targetWebContentsId: 1,
      extensionActions: extensions,  bookmarkActionVisible: true,
      bookmarkActionEnabled: true, siteMenuVisible: true, siteActionEnabled: true),
      dark: dark, onAction: { _ in })
    let window = NSWindow(contentRect: content.view.bounds, styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false; window.contentView = content.view
    defer { session.dismiss(); window.close() }
    content.view.layoutSubtreeIfNeeded()
    try body(content.view)
    XCTAssertFalse(window.isVisible, "Layout checks never show a window on the user's desktop")
  }

  func testQuickButtonsKeepLargeTargetsWithSmallerIconsAndUnclippedShadows() throws {
    for dark in [false, true] {
      try fixture(dark: dark) { root in
        XCTAssertEqual(root.frame.width, 244)
        let quick = try view("radius.page-actions.quick", in: root)
        XCTAssertFalse(quick.clipsToBounds)
        let buttons = descendants(quick).compactMap { $0 as? NSButton }
        XCTAssertEqual(buttons.map { $0.accessibilityLabel() }, ["Share", "Copy Link", "Split", "Bookmark Page…"])
        XCTAssertEqual(buttons.count, 4)
        for (index, button) in buttons.enumerated() {
          XCTAssertEqual(button.frame.size, CGSize(width: 49, height: 36))
          XCTAssertEqual(button.image?.size, CGSize(width: 17, height: 17))
          XCTAssertEqual(button.imagePosition, .imageOnly)
          XCTAssertFalse(button.isBordered, "Do not reintroduce the system bezel that shrinks the visible button")
          XCTAssertEqual(button.layer?.borderWidth, 0.5)
          XCTAssertGreaterThan(button.layer?.shadowOpacity ?? 0, 0)
          XCTAssertEqual(button.layer?.shadowRadius, 2.5)
          XCTAssertEqual(button.layer?.shadowOpacity, dark ? 0.26 : 0.16)
          XCTAssertFalse(button.clipsToBounds)
          XCTAssertEqual(button.layer?.masksToBounds, false)
          XCTAssertEqual(button.layer?.shadowPath?.boundingBoxOfPath, button.bounds)
          if index > 0 { XCTAssertEqual(button.frame.minX - buttons[index-1].frame.maxX, 8) }
        }
        try image(root, name: dark ? "quick-buttons-dark" : "quick-buttons-light", dark: dark)
      }
    }
  }

  func testQuickButtonRenderedShadowsFallBelowInsteadOfAbove() throws {
    for dark in [false, true] {
      try fixture(dark: dark) { root in
        let quick = try view("radius.page-actions.quick", in: root)
        let buttons = descendants(quick).compactMap { $0 as? NSButton }
        root.layer?.backgroundColor = NSColor(calibratedWhite: dark ? 0.15 : 0.94, alpha: 1).cgColor
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
          pixelsWide: Int(root.bounds.width * 2), pixelsHigh: Int(root.bounds.height * 2),
          bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
          colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = root.bounds.size
        root.cacheDisplay(in: root.bounds, to: bitmap)
        for button in buttons {
          let frame = button.convert(button.bounds, to: root)
          let top = root.isFlipped ? frame.minY : root.bounds.maxY - frame.maxY
          let bottom = top + frame.height
          let centerX = Int(frame.midX * 2)
          func meanBrightness(y: Int) throws -> CGFloat {
            let values = try ((centerX - 8)...(centerX + 8)).map { x -> CGFloat in
              let color = try XCTUnwrap(bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB))
              return (color.redComponent + color.greenComponent + color.blueComponent) / 3
            }
            return values.reduce(0, +) / CGFloat(values.count)
          }
          let above = try meanBrightness(y: Int(top * 2) - 4)
          let below = try meanBrightness(y: Int(bottom * 2) + 3)
          XCTAssertLessThan(below, above,
            "The rendered black shadow must be stronger below \(button.title), dark=\(dark)")
        }
        try image(root, name: dark ? "downward-shadow-dark" : "downward-shadow-light", dark: dark)
      }
    }
  }

  func testEmptyExtensionsEndAtThePlusTileWithoutSettingsOrReservedSpace() throws {
    try fixture { root in
      let grid = try view("radius.page-actions.extensions", in: root)
      let add = try view("radius.page-actions.add-extension", in: root)
      let buttons = descendants(grid).compactMap { $0 as? NSButton }
      XCTAssertEqual(buttons.count, 1)
      XCTAssertTrue(buttons.first === add)
      XCTAssertEqual(add.frame.size, CGSize(width: 49, height: 36))
      XCTAssertEqual((add as? NSButton)?.imagePosition, .imageOnly)
      XCTAssertFalse(descendants(root).contains { $0.accessibilityIdentifier() == "radius.page-actions.heading.settings" })
      XCTAssertFalse(descendants(root).contains { $0 is NSBox })
      XCTAssertEqual(descendants(root).compactMap { $0 as? NSTextField }
        .filter { $0.accessibilityIdentifier().hasPrefix("radius.page-actions.heading.") }
        .map(\.stringValue), ["Extensions"])
      XCTAssertLessThanOrEqual(root.frame.height, 150, "Removed settings must not leave an empty scroll region")
      XCTAssertEqual(grid.convert(grid.bounds, to: root).minY, 12, accuracy: 0.5)
      try image(root, name: "empty-extensions")
    }
  }

  func testExtensionGridWrapsInToolbarOrderAndPreservesNamesAndDisabledActions() throws {
    let actions = (0..<9).reversed().map { index in RadiusNativeExtensionAction(
      extensionId: "id-\(index)", extensionName: "Extension \(index)", title: "Action \(index)",
      enabled: index != 5, toolbarOrder: index, badgeText: index == 2 ? "3" : "") }
    try fixture(extensions: actions) { root in
      let grid = try view("radius.page-actions.extensions", in: root)
      let buttons = descendants(grid).compactMap { $0 as? NSButton }
      XCTAssertEqual(buttons.count, 10)
      XCTAssertEqual(buttons.dropLast().map { $0.accessibilityLabel() }, (0..<9).map { "Extension \($0)" })
      for (index, button) in buttons.enumerated() {
        XCTAssertEqual(button.frame.size, CGSize(width: 49, height: 36))
        XCTAssertTrue(grid.bounds.contains(button.convert(button.bounds, to: grid)))
        if index < 9 {
          XCTAssertEqual(button.image?.size, CGSize(width: 24, height: 24))
          XCTAssertEqual(RadiusNativeTooltip.content(for: button)?.title, "Extension \(index) — Action \(index)")
        }
        if index % 4 > 0 { XCTAssertTrue(button.superview === buttons[index-1].superview) }
        else if index > 0 { XCTAssertFalse(button.superview === buttons[index-1].superview) }
      }
      XCTAssertFalse(buttons[5].isEnabled)
      XCTAssertEqual(buttons[2].accessibilityValue() as? String, "3")
      try image(root, name: "extension-grid")
    }
  }

  func testRaisedHoverAndPressChangePaintWithoutChangingGeometry() throws {
    try fixture { root in
      let quick = try view("radius.page-actions.quick", in: root)
      let button = try XCTUnwrap(descendants(quick).first { $0 is RadiusNativeSidebarActionButton } as? RadiusNativeSidebarActionButton)
      let frame = button.frame, imageSize = button.image?.size
      let original = button.layer?.backgroundColor
      let event = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero,
        modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil, eventNumber: 1, trackingNumber: 1, userData: nil))
      button.mouseEntered(with: event)
      XCTAssertNotEqual(button.layer?.backgroundColor, original)
      button.highlight(true)
      XCTAssertEqual(button.layer?.shadowOpacity, 0)
      button.highlight(false); button.mouseExited(with: event)
      XCTAssertEqual(button.layer?.shadowOpacity, 0.16)
      XCTAssertEqual(button.layer?.backgroundColor, original)
      XCTAssertEqual(button.frame, frame); XCTAssertEqual(button.image?.size, imageSize)
      button.isEnabled = false
      XCTAssertEqual(button.layer?.shadowOpacity, 0)
      XCTAssertEqual(button.alphaValue, 0.45)
      button.isEnabled = true
      XCTAssertEqual(button.alphaValue, 1)
      XCTAssertEqual(button.layer?.shadowOpacity, 0.16)
    }
  }

  func testMalformedAndOversizedExtensionIconsKeepTheNativeFallback() throws {
    let icons = ["data:image/png;base64,not-an-image", "DATA:IMAGE/PNG;BASE64," + String(repeating: "A", count: 128_001)]
    try fixture(extensions: icons.enumerated().map { .init(extensionId: "bad-\($0.offset)", iconUrl: $0.element) }) { root in
      let grid = try view("radius.page-actions.extensions", in: root)
      for button in descendants(grid).compactMap({ $0 as? NSButton }).dropLast() {
        XCTAssertNotNil(button.image)
        XCTAssertEqual(button.image?.size, CGSize(width: 24, height: 24))
      }
    }
  }

  func testRaisedShadowFollowsResizeWithoutExpandingTheClickTarget() {
    let container = NSView(frame: CGRect(x: 0, y: 0, width: 140, height: 100))
    let button = RadiusNativeSidebarActionButton(frame: CGRect(x: 20, y: 20, width: 49, height: 36))
    container.addSubview(button)
    button.update(dark: false, surface: .raised)
    button.layout()
    XCTAssertEqual(button.layer?.shadowPath?.boundingBoxOfPath, button.bounds)
    XCTAssertNil(button.hitTest(CGPoint(x: button.frame.maxX + 2, y: button.frame.midY)))
    button.frame.size.width = 65
    button.layout()
    XCTAssertEqual(button.layer?.shadowPath?.boundingBoxOfPath, button.bounds)
    XCTAssertTrue(button.hitTest(CGPoint(x: button.frame.midX, y: button.frame.midY)) === button)
    button.update(dark: false, surface: .plain)
    XCTAssertEqual(button.layer?.shadowOpacity, 0)
    XCTAssertNil(button.layer?.shadowPath)
  }

  private func image(_ root: NSView, name: String, dark: Bool = false) throws {
    guard let directory = ProcessInfo.processInfo.environment["RADIUS_SIDEBAR_BROWSER_IMAGES"] else { return }
    // Offscreen layout evidence only. A neutral fixture ground makes the
    // transparent popover content readable without pretending to capture glass.
    root.layer?.backgroundColor = NSColor(calibratedWhite: dark ? 0.15 : 0.94, alpha: 1).cgColor
    let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
      pixelsWide: Int(root.bounds.width * 2), pixelsHigh: Int(root.bounds.height * 2),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    bitmap.size = root.bounds.size
    root.cacheDisplay(in: root.bounds, to: bitmap)
    try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
      .write(to: URL(fileURLWithPath: directory).appendingPathComponent(name + ".png"))
  }
}
