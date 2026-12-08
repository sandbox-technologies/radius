import AppKit
import QuartzCore
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeFloatingSidebarCornerTests: XCTestCase {
  func testMaterialTintBorderAndShadowUseTheSameFourCornersAfterResize() throws {
    let backdrop = RadiusNativeFloatingSidebarBackdrop(frame: .zero)
    for dark in [false, true] {
      for size in [CGSize(width: 220, height: 500), CGSize(width: 290, height: 708),
                   CGSize(width: 360, height: 828)] {
        backdrop.frame = CGRect(origin: .zero, size: size)
        backdrop.update(theme: .init(accentColor: .rgb255(135, 110, 200)), dark: dark)
        let material = try XCTUnwrap(backdrop.subviews.first as? RadiusNativeWindowBackdropView)
        let mask = try XCTUnwrap(material.layer?.mask as? CAShapeLayer)
        let radius = RadiusNativePageCorners.radius
        XCTAssertEqual(RadiusNativeFloatingSidebarBackdrop.cornerRadius, radius)
        let outline = CGPath(roundedRect: backdrop.bounds, cornerWidth: radius, cornerHeight: radius, transform: nil)
        XCTAssertEqual(material.frame, backdrop.bounds)
        XCTAssertEqual(mask.path, outline, "The tint mask must not retain square corners")
        XCTAssertEqual(backdrop.layer?.shadowPath, outline)
        XCTAssertEqual(material.glassView.cornerRadius, radius)
        if let fallback = material.glassView.effectView as? NSVisualEffectView {
          let image = try XCTUnwrap(fallback.maskImage, "The fallback material needs its own mask")
          XCTAssertEqual(image.size, CGSize(width: 2 * radius + 1, height: 2 * radius + 1))
          XCTAssertEqual(image.capInsets.top, radius)
          XCTAssertEqual(image.capInsets.bottom, radius)
          XCTAssertEqual(image.capInsets.left, radius)
          XCTAssertEqual(image.capInsets.right, radius)
        } else if #available(macOS 26.0, *) {
          let glass = try XCTUnwrap(material.glassView.effectView as? NSGlassEffectView)
          XCTAssertEqual(glass.cornerRadius, radius)
        }
        let border = try XCTUnwrap(backdrop.layer?.sublayers?.compactMap { $0 as? CAShapeLayer }.first)
        XCTAssertEqual(border.lineWidth, 0.5)
        XCTAssertEqual(border.path, CGPath(roundedRect: backdrop.bounds.insetBy(dx: 0.25, dy: 0.25),
          cornerWidth: radius - 0.25, cornerHeight: radius - 0.25, transform: nil))
        XCTAssertFalse(backdrop.layer?.masksToBounds ?? true, "The shadow must remain unclipped")
        XCTAssertNil(backdrop.hitTest(.init(x: 20, y: 20)))
      }
    }
  }

  func testMaterialMaskHasIdenticalAlphaAtEveryCornerAtOneAndTwoTimesScale() throws {
    let material = RadiusNativeGlassEffectView(placement: .overlay, cornerRadius: 12,
      preferLiquidGlass: false)
    let image = try XCTUnwrap((material.effectView as? NSVisualEffectView)?.maskImage)
    for scale in [1, 2] {
      let side = 25 * scale
      let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
      bitmap.size = image.size
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = try XCTUnwrap(NSGraphicsContext(bitmapImageRep: bitmap))
      image.draw(in: CGRect(origin: .zero, size: image.size))
      NSGraphicsContext.restoreGraphicsState()
      func alpha(_ x: Int, _ y: Int) -> CGFloat { bitmap.colorAt(x: x, y: y)?.alphaComponent ?? -1 }
      XCTAssertEqual(alpha(0, 0), 0, accuracy: 0.01)
      XCTAssertEqual(alpha(side / 2, side / 2), 1, accuracy: 0.01)
      for y in 0..<(12 * scale) { for x in 0..<(12 * scale) {
        let expected = alpha(x, y)
        XCTAssertEqual(alpha(side - 1 - x, y), expected, accuracy: 0.02)
        XCTAssertEqual(alpha(x, side - 1 - y), expected, accuracy: 0.02)
        XCTAssertEqual(alpha(side - 1 - x, side - 1 - y), expected, accuracy: 0.02)
      }}
      if let directory = ProcessInfo.processInfo.environment["RADIUS_FLOATING_SIDEBAR_IMAGES"] {
        try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to:
          URL(fileURLWithPath: directory).appendingPathComponent("corner-mask-\(scale)x.png"))
      }
    }
  }
}
