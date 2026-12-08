import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativePinnedTabCornerTests: XCTestCase {
  private final class Canvas: NSView { override var isFlipped: Bool { true } }

  private func item(pinned: Bool, active: Bool, width: CGFloat) -> RadiusTabPresentationItem {
    .init(id: "corner-test", kind: pinned ? .pinnedTab : .tab, tabIds: [1], groupId: nil,
      title: "Pinned", active: active, pinned: pinned, collapsed: false,
      frame: .init(x: 20, y: 20, width: width, height: 40))
  }

  func testPinnedFillUsesTheRoundedSurfaceWithoutAnOutlineForStandaloneAndExternallyManagedRows() throws {
    for dark in [false, true] { for external in [false, true] { for width: CGFloat in [56, 311] {
      let host = Canvas(frame: .init(x: 0, y: 0, width: 360, height: 80))
      host.wantsLayer = true
      let row = RadiusNativeTabRowView(item: item(pinned: true, active: false, width: width))
      host.addSubview(row)
      for (pinned, active) in [(true, false), (true, true), (false, false), (true, false)] {
        row.applyPresentation(item: item(pinned: pinned, active: active, width: width), tab: nil, group: nil,
          accentColor: .systemBlue, dark: dark, metrics: .radiusDefaults, visualStyle: .radiusDefaults,
          motion: RadiusNativeMotionConfiguration.radiusDefaults.respectingReducedMotion(true),
          selectionManagedExternally: external)
        host.layoutSubtreeIfNeeded()
        row.layoutSubtreeIfNeeded()
        let surface = try XCTUnwrap((external ? host : row).subviews
          .first { $0.identifier?.rawValue == "radius.tab.selection-surface" })
        surface.layoutSubtreeIfNeeded()
        XCTAssertEqual(row.layer?.borderWidth, 0, "The square hit-target layer must never paint a border")
        XCTAssertNil(row.layer?.borderColor)
        XCTAssertEqual(surface.layer?.borderWidth, 0, "Pinned tiles use neutral fill without an outline")
        XCTAssertEqual(surface.layer?.cornerRadius,
          CGFloat(pinned ? RadiusNativeTabMetrics.radiusDefaults.pinnedTileCornerRadius
            : RadiusNativeTabMetrics.radiusDefaults.rowCornerRadius))
        XCTAssertFalse(surface.layer?.masksToBounds ?? true, "Keep raised-selection shadows unclipped")
        XCTAssertNil(surface.hitTest(.init(x: 1, y: 1)))
      }
    } } }
  }

  func testUnselectedPinnedCornersRemainTransparentAtBothScales() throws {
    for dark in [false, true] { for scale in [1, 2] { for width in [56, 311] {
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 360, height: 80),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let row = RadiusNativeTabRowView(item: item(pinned: true, active: false, width: CGFloat(width)))
      row.dark = dark
      row.motionConfiguration = row.motionConfiguration.respectingReducedMotion(true)
      window.contentView?.addSubview(row)
      window.contentView?.layoutSubtreeIfNeeded()
      row.layoutSubtreeIfNeeded()
      let surface = try XCTUnwrap(row.subviews.first { $0.identifier?.rawValue == "radius.tab.selection-surface" })
      surface.layoutSubtreeIfNeeded()
      let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width * scale,
        pixelsHigh: 40 * scale, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
        isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
      bitmap.size = .init(width: width, height: 40)
      let graphics = try XCTUnwrap(NSGraphicsContext(bitmapImageRep: bitmap))
      // AppKit may keep an NSView's backing layer out of its parent's CA
      // sublayers until the window is ordered. Composite the two paint owners
      // explicitly here; the Electron test checks their real window pixels.
      surface.layer?.render(in: graphics.cgContext)
      row.layer?.render(in: graphics.cgContext)
      for (x, y) in [(0, 0), (width * scale - 1, 0), (0, 40 * scale - 1), (width * scale - 1, 40 * scale - 1)] {
        XCTAssertEqual(bitmap.colorAt(x: x, y: y)?.alphaComponent ?? 1, 0, accuracy: 0.001,
          "No square border outside the rounded silhouette: dark=\(dark), scale=\(scale), width=\(width)")
      }
      XCTAssertEqual(bitmap.colorAt(x: width * scale / 4, y: 20 * scale)?.alphaComponent ?? 0,
        RadiusNativePinnedTabPaint.resolve(dark: dark, hovered: false).fill.alpha, accuracy: 1.0 / 255,
        "Paint the neutral overlay at its intended opacity; do not hide the tile")
      XCTAssertFalse(window.isVisible)
    } } }
  }
}
