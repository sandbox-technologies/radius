import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeActionIconOpticsTests: XCTestCase {
  private let canvas = CGRect(x: 2, y: 2, width: 20, height: 20)

  private func capture(_ symbol: String, optics: RadiusNativeActionIconOptics,
    window: NSWindow) throws -> (CGRect, Double) {
    let holder = NSView(frame: CGRect(x: 0, y: 0, width: 24, height: 24))
    window.contentView?.addSubview(holder)
    defer { holder.removeFromSuperview() }
    let icon = NSImageView(frame: optics.frame(in: canvas))
    icon.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 20, weight: .regular))
    icon.imageScaling = .scaleProportionallyUpOrDown
    icon.contentTintColor = .black
    holder.addSubview(icon)
    let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
      pixelsWide: 48, pixelsHigh: 48, bitsPerSample: 8, samplesPerPixel: 4,
      hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    bitmap.size = holder.bounds.size
    bitmap.bitmapData?.initialize(repeating: 0, count: bitmap.bytesPerRow * bitmap.pixelsHigh)
    holder.cacheDisplay(in: holder.bounds, to: bitmap)
    var minX = 48, minY = 48, maxX = -1, maxY = -1
    var ink = 0.0
    for y in 0..<48 { for x in 0..<48 {
      let alpha = try XCTUnwrap(bitmap.colorAt(x: x, y: y)).alphaComponent
      ink += alpha / 4
      if alpha >= 0.2 {
        minX = min(minX, x); maxX = max(maxX, x)
        minY = min(minY, y); maxY = max(maxY, y)
      }
    } }
    return (CGRect(x: Double(minX) / 2, y: Double(minY) / 2,
      width: Double(maxX - minX + 1) / 2, height: Double(maxY - minY + 1) / 2), ink)
  }

  func testFamilyCorrectionsAreBoundedAndUnchangedIconsKeepTheirCanvas() {
    for symbol in RadiusNativeActionIcons.symbolsByActionID.values {
      let optics = RadiusNativeActionIconOptics.forSymbol(symbol)
      let frame = optics.frame(in: canvas)
      XCTAssertGreaterThanOrEqual(optics.scale, 0.9)
      XCTAssertLessThanOrEqual(optics.scale, 1)
      XCTAssertLessThanOrEqual(abs(optics.offset.x), 0.5)
      XCTAssertLessThanOrEqual(abs(optics.offset.y), 0.5)
      XCTAssertEqual(frame.width, frame.height, "No aspect-ratio stretching")
      XCTAssertTrue(CGRect(x: 0, y: 0, width: 24, height: 24).contains(frame))
    }
    for symbol in ["bubble.left", "ellipsis.bubble", "gearshape", "arrow.left", "arrow.right",
      "1.magnifyingglass", "plus.magnifyingglass", "minus.magnifyingglass", "link", "terminal"] {
      XCTAssertEqual(RadiusNativeActionIconOptics.forSymbol(symbol).frame(in: canvas), canvas, symbol)
    }
    let left = RadiusNativeActionIconOptics.forSymbol("rectangle.lefthalf.filled")
    XCTAssertEqual(left, .forSymbol("rectangle.righthalf.filled"))
    XCTAssertEqual(left, .forSymbol("rectangle.bottomhalf.filled"))
    XCTAssertEqual(RadiusNativeActionIconOptics.forSymbol("chevron.left").scale,
      RadiusNativeActionIconOptics.forSymbol("chevron.right").scale)
  }

  func testDenseFamiliesLoseInkAndSearchTabsGainsClearanceInActualNativeRendering() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 80, height: 80),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    for symbol in ["rectangle.lefthalf.filled", "rectangle.righthalf.filled", "rectangle.bottomhalf.filled",
      "rectangle.and.text.magnifyingglass", "circle.lefthalf.filled", "person.crop.circle", "chevron.left", "chevron.right"] {
      let before = try capture(symbol, optics: .init(), window: window)
      let after = try capture(symbol, optics: .forSymbol(symbol), window: window)
      if symbol != "rectangle.and.text.magnifyingglass" {
        XCTAssertLessThan(after.1, before.1 * 0.97, symbol)
      }
      XCTAssertGreaterThan(after.1, before.1 * 0.65, "Keep the glyph legible: \(symbol)")
      XCTAssertTrue(CGRect(x: 2, y: 2, width: 20, height: 20).contains(after.0), symbol)
      if symbol == "rectangle.and.text.magnifyingglass" {
        XCTAssertLessThan(after.0.width, before.0.width)
      }
    }
    XCTAssertFalse(window.isVisible)
  }

  func testNewTerminalUsesTheSameRoundedGlyphInActionsAndEmptySearch() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 800, height: 600),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    for isCommand in [false, true] {
      let editor = RadiusNativeOmniboxEditorView(frame: .zero)
      editor.commandPalette = true
      window.contentView?.addSubview(editor)
      defer { editor.dismissActiveSession(); editor.removeFromSuperview() }
      let item = RadiusNativeOmniboxSuggestion(id: "terminal", title: "New Terminal",
        paletteAction: isCommand ? nil : "new-terminal", type: isCommand ? "radius-command" : "radius-action",
        actionId: isCommand ? "terminal.new" : nil)
      XCTAssertTrue(editor.show(request: .init(promptId: "terminal", anchorRect: .init(x: 40, y: 40, width: 720, height: 456),
        initialValue: "", suggestions: isCommand ? [] : [item], actions: isCommand ? [item] : [],
        actionsTabEnabled: true, initialActionsMode: isCommand), onInput: { _ in }, onResolve: { _ in }))
      let row = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier().hasPrefix("radius.omnibar.suggestion.") })
      let icon = try XCTUnwrap(row.subviews.compactMap { $0 as? NSImageView }.first)
      XCTAssertTrue(icon.image === RadiusNativeOmniboxTerminalGlyph.image)
      XCTAssertEqual(icon.frame.size, CGSize(width: RadiusNativeOmniboxRowMetrics.iconSize,
        height: RadiusNativeOmniboxRowMetrics.iconSize))
      XCTAssertTrue(editor.debugTextFieldIsFirstResponder)
    }
  }
}
