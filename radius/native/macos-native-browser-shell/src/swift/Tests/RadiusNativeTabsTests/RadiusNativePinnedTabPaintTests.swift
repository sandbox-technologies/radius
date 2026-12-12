import AppKit
import XCTest
@testable import RadiusNativeTabs

final class RadiusNativePinnedTabPaintTests: XCTestCase {
  private func composite(_ foreground: RadiusNativeRGBA, over background: RadiusNativeRGBA) -> RadiusNativeRGBA {
    .init(red: foreground.red * foreground.alpha + background.red * (1 - foreground.alpha),
      green: foreground.green * foreground.alpha + background.green * (1 - foreground.alpha),
      blue: foreground.blue * foreground.alpha + background.blue * (1 - foreground.alpha))
  }

  // Linearize sRGB before calculating relative luminance and CIE L*; raw RGB
  // averages are not a perceptual lightness measurement. W3C CSS Color 4 uses
  // the same sRGB transfer function and CIE Lab conversion.
  private func luminance(_ color: RadiusNativeRGBA) -> Double {
    func linear(_ c: Double) -> Double { c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
    return 0.2126 * linear(color.red) + 0.7152 * linear(color.green) + 0.0722 * linear(color.blue)
  }
  private func lightness(_ color: RadiusNativeRGBA) -> Double {
    let y = luminance(color)
    return y > 216.0 / 24389 ? 116 * cbrt(y) - 16 : (24389.0 / 27) * y
  }

  func testRestingLightTilesFollowDiasMeasuredLightnessHierarchyAcrossSpaceTints() {
    let backdrops: [RadiusNativeRGBA] = [.rgb255(228, 228, 228), .rgb255(224, 230, 240),
      .rgb255(228, 223, 239), .rgb255(221, 233, 226), .rgb255(236, 229, 221)]
    let resting = RadiusNativePinnedTabPaint.resolve(dark: false, hovered: false)
    let hovered = RadiusNativePinnedTabPaint.resolve(dark: false, hovered: true)
    XCTAssertEqual(resting.fill, .black.withAlpha(0.055))
    XCTAssertEqual(hovered.fill, .black.withAlpha(0.085))
    for backdrop in backdrops {
      let tile = composite(resting.fill, over: backdrop)
      let hover = composite(hovered.fill, over: backdrop)
      let drop = lightness(backdrop) - lightness(tile)
      XCTAssertGreaterThan(drop, 3.8)
      XCTAssertLessThan(drop, 5.0)
      XCTAssertGreaterThan(lightness(tile) - lightness(hover), 2)
      XCTAssertLessThan(lightness(tile) - lightness(hover), 3)
      // White is reserved for the existing raised selection, not every pin.
      let active = composite(.white.withAlpha(0.59), over: backdrop)
      XCTAssertGreaterThan(lightness(active) - lightness(tile), 7)
      XCTAssertGreaterThan((luminance(tile) + 0.05) / 0.05, 12)
    }
  }

  func testDarkTilesStayNeutralAndPreserveShortcutContrast() {
    for backdrop: RadiusNativeRGBA in [.rgb255(36, 36, 44), .rgb255(41, 37, 49), .rgb255(33, 42, 40)] {
      let rest = composite(RadiusNativePinnedTabPaint.resolve(dark: true, hovered: false).fill, over: backdrop)
      let hover = composite(RadiusNativePinnedTabPaint.resolve(dark: true, hovered: true).fill, over: backdrop)
      XCTAssertGreaterThan(lightness(rest) - lightness(backdrop), 3)
      XCTAssertLessThan(lightness(rest) - lightness(backdrop), 8)
      XCTAssertGreaterThan(lightness(hover), lightness(rest))
      for tile in [rest, hover] {
        // Pinned tiles hide the title. The shortcut hint is their visible text.
        let text = composite(RadiusNativeTabAppearance.radiusDefaults.secondaryText(dark: true), over: tile)
        XCTAssertGreaterThan((luminance(text) + 0.05) / (luminance(tile) + 0.05), 4.5)
      }
    }
  }

  @MainActor func testNativeRowsConsumeSharedPaintWithoutChangingSelectionOrGeometry() throws {
    let host = NSView(frame: .init(x: 0, y: 0, width: 360, height: 100))
    host.wantsLayer = true
    for dark in [false, true] { for external in [false, true] {
      let item = RadiusTabPresentationItem(id: "pin", kind: .pinnedTab, tabIds: [1], groupId: nil,
        title: "Pinned", active: false, pinned: true, collapsed: false,
        frame: .init(x: 20, y: 20, width: 96, height: 40))
      let row = RadiusNativeTabRowView(item: item)
      host.addSubview(row)
      defer { row.removeFromSuperview() }
      row.applyPresentation(item: item, tab: nil, group: nil, accentColor: .systemPink, dark: dark,
        metrics: .radiusDefaults, visualStyle: .radiusDefaults,
        motion: RadiusNativeMotionConfiguration.radiusDefaults.respectingReducedMotion(true),
        selectionManagedExternally: external)
      let originalFrame = row.frame
      for hover in [false, true, false] {
        row.reconcilePointerHover(at: hover ? .zero : nil)
        host.layoutSubtreeIfNeeded(); row.layoutSubtreeIfNeeded()
        let surface = try XCTUnwrap((external ? host : row).subviews.first {
          $0.identifier?.rawValue == "radius.tab.selection-surface"
        })
        let fill = try XCTUnwrap(surface.layer?.backgroundColor.flatMap(NSColor.init(cgColor:))?.usingColorSpace(.sRGB))
        if hover {
          XCTAssertEqual(fill.alphaComponent, 0)
          XCTAssertNotNil(row.debugBackgroundFillColors, "Hover uses the same fill as selection")
        } else {
          let paint = RadiusNativePinnedTabPaint.resolve(dark: dark, hovered: false)
          XCTAssertEqual(Double(fill.redComponent), paint.fill.red, accuracy: 0.001)
          XCTAssertEqual(Double(fill.greenComponent), paint.fill.green, accuracy: 0.001)
          XCTAssertEqual(Double(fill.blueComponent), paint.fill.blue, accuracy: 0.001)
          XCTAssertEqual(Double(fill.alphaComponent), paint.fill.alpha, accuracy: 0.001)
          XCTAssertNil(row.debugBackgroundFillColors)
        }
        XCTAssertEqual(row.frame, originalFrame)
        XCTAssertEqual(surface.layer?.borderWidth, 0, "Resting and hovered pinned tiles remain outline-free")
        XCTAssertEqual(row.layer?.borderWidth, 0)
      }
    } }
  }

  @MainActor func testCaptureLightAndDarkNativePinnedStatesOnIsolatedDisplay() throws {
    guard let displayID = ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init) else {
      throw XCTSkip("Use the macOS virtual display for native color verification")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = NSPanel(contentRect: .init(x: screen.frame.minX + 40, y: screen.frame.minY + 40,
      width: 520, height: 206), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    XCTAssertTrue(screen.frame.contains(window.frame))
    let canvas = try XCTUnwrap(window.contentView)
    canvas.wantsLayer = true
    for dark in [false, true] {
      canvas.subviews.forEach { $0.removeFromSuperview() }
      canvas.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
      canvas.layer?.backgroundColor = NSColor(srgbRed: dark ? 36.0/255 : 228.0/255,
        green: dark ? 36.0/255 : 228.0/255, blue: dark ? 44.0/255 : 228.0/255, alpha: 1).cgColor
      for (index, title) in ["Resting", "Hover", "Selected"].enumerated() {
        let label = NSTextField(labelWithString: title)
        label.textColor = dark ? .white : .black
        label.font = .systemFont(ofSize: 12)
        label.frame = .init(x: 20 + CGFloat(index) * 170, y: 158, width: 150, height: 20)
        canvas.addSubview(label)
        let item = RadiusTabPresentationItem(id: title, kind: .pinnedTab, tabIds: [index + 1], groupId: nil,
          title: title, active: index == 2, pinned: true, collapsed: false,
          frame: .init(x: 20 + CGFloat(index) * 170, y: 95, width: 140, height: 40))
        let row = RadiusNativeTabRowView(item: item)
        canvas.addSubview(row)
        row.applyPresentation(item: item, tab: nil, group: nil, accentColor: .systemPurple, dark: dark,
          metrics: .radiusDefaults, visualStyle: .radiusDefaults,
          motion: RadiusNativeMotionConfiguration.radiusDefaults.respectingReducedMotion(true),
          selectionManagedExternally: false)
        if index == 1 { row.reconcilePointerHover(at: .zero) }
      }
      window.orderFront(nil)
      canvas.layoutSubtreeIfNeeded(); canvas.displayIfNeeded()
      if let directory = ProcessInfo.processInfo.environment["RADIUS_PINNED_COLOR_EVIDENCE_DIR"] {
        try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
        let bitmap = try XCTUnwrap(canvas.bitmapImageRepForCachingDisplay(in: canvas.bounds))
        canvas.cacheDisplay(in: canvas.bounds, to: bitmap)
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to:
          URL(fileURLWithPath: directory).appendingPathComponent(dark ? "pinned-dark.png" : "pinned-light.png"))
      }
    }
    XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
  }
}
