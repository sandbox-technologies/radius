import AppKit
import QuartzCore
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativePaneFaviconTests: XCTestCase {
  private func glyph(_ color: NSColor, opaque: Bool = false, detail: NSColor? = nil) -> NSImage {
    NSImage(size: .init(width: 32, height: 32), flipped: false) { bounds in
      color.setFill()
      (opaque ? bounds : bounds.insetBy(dx: 4, dy: 4)).fill()
      if let detail {
        detail.setFill(); CGRect(x: 8, y: 8, width: 8, height: 8).fill()
      }
      return true
    }
  }

  private func uri(_ image: NSImage) throws -> String {
    let bitmap = try XCTUnwrap(NSBitmapImageRep(data: XCTUnwrap(image.tiffRepresentation)))
    return "data:image/png;base64," + (try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))).base64EncodedString()
  }

  func testOnlyLowContrastNeutralGlyphsAreAdaptedWithoutMutatingTheSource() {
    for color in [NSColor(srgbRed: 34 / 255, green: 32 / 255, blue: 26 / 255, alpha: 1), .white] {
      let source = glyph(color)
      let favicon = RadiusNativePaneFavicon(source)
      let darkGlyph = color != .white
      let adapted = favicon.image(backgroundLuminance: darkGlyph ? 0 : 1)
      XCTAssertTrue(adapted.isTemplate)
      XCTAssertFalse(source.isTemplate)
      XCTAssertFalse(adapted === source)
      XCTAssertTrue(favicon.image(backgroundLuminance: darkGlyph ? 1 : 0) === source)
      XCTAssertTrue(favicon.image(backgroundLuminance: darkGlyph ? 0 : 1) === adapted)
    }
    for source in [glyph(.systemBlue), glyph(.black, opaque: true),
                   glyph(.black, detail: .white), glyph(.black, detail: .systemBlue),
                   glyph(.clear)] {
      let favicon = RadiusNativePaneFavicon(source)
      for background in [0.0, 0.18, 1.0] {
        XCTAssertTrue(favicon.image(backgroundLuminance: background) === source)
      }
    }
  }

  func testRadiusBrandLogoAdaptsToTheScreenshotHeaderColor() throws {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .appendingPathComponent("../../../../../../../packages/brand/src/assets/logos/logomark-solid.svg")
    let image = try XCTUnwrap(NSImage(contentsOf: url))
    let favicon = RadiusNativePaneFavicon(image)
    // The shared brand asset is white on a transparent background.
    let dark = RadiusNativePaneHeaderAppearance(argb: 0xff202020)
    XCTAssertTrue(favicon.image(backgroundLuminance: dark.luminance) === image)
    XCTAssertTrue(favicon.image(backgroundLuminance: 1).isTemplate)
  }

  func testStackedFaviconCardsLightenForLowContrastDarkGlyphs() {
    let background = RadiusNativeSplitFaviconStackView.darkCardFill(for: glyph(.white))
    let lifted = RadiusNativeSplitFaviconStackView.darkCardFill(for: glyph(.black))
    XCTAssertLessThan(RadiusNativeSpaceDotColor.contrast(.black, on: background), 3)
    XCTAssertGreaterThan(RadiusNativeSpaceDotColor.contrast(.black, on: lifted), 4.5)
    XCTAssertEqual(RadiusNativeSplitFaviconStackView.darkCardFill(for: glyph(.systemBlue)), background)
    XCTAssertEqual(RadiusNativeSplitFaviconStackView.darkCardFill(for: glyph(.black, opaque: true)), background)
    XCTAssertEqual(RadiusNativeSplitFaviconStackView.darkCardFill(for: glyph(.clear)), background)
  }

  func testFaviconStackCrossfadesFocusChangesAndRespectsReducedMotion() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 100, height: 40),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let stack = RadiusNativeSplitFaviconStackView(frame: .init(x: 0, y: 0, width: 24, height: 20))
    stack.wantsLayer = true
    window.contentView?.addSubview(stack)
    let layer = try XCTUnwrap(stack.layer)
    let key = RadiusNativeSplitFaviconStackView.focusFadeKey
    let first = glyph(.systemBlue), second = glyph(.systemRed)
    stack.apply(images: [first, second], dark: true, frontTabId: 1, reducedMotion: false)
    XCTAssertNil(layer.animation(forKey: key))
    stack.apply(images: [second, first], dark: true, frontTabId: 2, reducedMotion: false)
    if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      let fade = try XCTUnwrap(layer.animation(forKey: key) as? CATransition)
      XCTAssertEqual(fade.type, .fade)
      XCTAssertEqual(fade.duration, RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000)
    }
    stack.apply(images: [first, second], dark: true, frontTabId: 1, reducedMotion: true)
    XCTAssertNil(layer.animation(forKey: key))
  }

  func testColorUpdatesRepaintTheSameFaviconAndRestoreItWithoutAnotherSnapshot() throws {
    let header = RadiusNativeSplitTitleHeader(frame: .init(x: 0, y: 0, width: 400, height: 37))
    let tab = RadiusNativeTab(tabId: 1, title: "Contact the team — Radius",
      favicons: [try uri(glyph(.black))])
    header.update(tab: tab, cellId: "cell", dark: false, splitEnabled: true, closeEnabled: true)
    let original = try XCTUnwrap(header.favicon.image)
    XCTAssertFalse(original.isTemplate)
    header.setPageAppearance(.init(argb: 0xff202020))
    let adapted = try XCTUnwrap(header.favicon.image)
    XCTAssertTrue(adapted.isTemplate)
    XCTAssertEqual(header.favicon.contentTintColor, .white)
    header.update(tab: tab, cellId: "cell", dark: false, splitEnabled: true, closeEnabled: true)
    XCTAssertTrue(header.favicon.image === adapted, "Unrelated snapshots reuse the analyzed icon")
    header.setPageAppearance(.init(argb: 0xffffffff))
    XCTAssertTrue(header.favicon.image === original)
    XCTAssertNil(header.favicon.contentTintColor)
    header.setPageAppearance(.init(argb: 0xff202020))
    header.setPageAppearance(nil)
    XCTAssertTrue(header.favicon.image === original)
    header.update(tab: .init(tabId: 1, title: "Colored", favicons: [try uri(glyph(.systemBlue))]),
      cellId: "cell", dark: true, splitEnabled: true, closeEnabled: true)
    XCTAssertEqual(header.favicon.image?.isTemplate, false)
    XCTAssertNil(header.favicon.contentTintColor, "A replacement colored favicon must not inherit a tint")
    header.update(tab: .init(tabId: 1, title: "Fallback"), cellId: "cell", dark: true,
      splitEnabled: true, closeEnabled: true)
    XCTAssertEqual(header.favicon.image?.isTemplate, true)
    XCTAssertEqual(header.favicon.contentTintColor, header.titleLabel.textColor)
  }

  func testHeaderColorUpdatesPreserveLoadingAndTrailingActivity() throws {
    let header = RadiusNativeSplitTitleHeader(frame: .init(x: 0, y: 0, width: 400, height: 37))
    header.update(tab: .init(tabId: 1, title: "Working", loading: true,
      favicons: [try uri(glyph(.black))], faviconStatus: .streaming), cellId: "cell",
      dark: false, splitEnabled: true, closeEnabled: true)
    let activity = try XCTUnwrap(header.activityView.layer?.sublayers?.first {
      $0.name == RadiusNativeChatActivityMotion.animationKey
    } as? CAShapeLayer)
    header.setPageAppearance(.init(argb: 0xff202020))
    XCTAssertTrue(header.favicon.isLoading)
    XCTAssertEqual(header.favicon.image?.isTemplate, true)
    XCTAssertTrue(header.activityView.isStreaming)
    XCTAssertEqual(activity.strokeColor, NSColor.white.withAlphaComponent(0.65).cgColor)
    header.setPageAppearance(.init(argb: 0xffffffff))
    XCTAssertTrue(header.favicon.isLoading)
    XCTAssertEqual(header.favicon.image?.isTemplate, false)
    XCTAssertTrue(header.activityView.isStreaming)
    XCTAssertNotEqual(activity.strokeColor, NSColor.white.withAlphaComponent(0.65).cgColor)
    XCTAssertFalse(header.favicon.isAnimating, "Detached views must not start animations")
    XCTAssertFalse(header.activityView.isAnimating)
  }

  func testRenderedBrandFaviconHasContrastOnDarkAndLightHeaders() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 400, height: 37),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let header = RadiusNativeSplitTitleHeader(frame: .init(x: 0, y: 0, width: 400, height: 37))
    window.contentView?.addSubview(header)
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .appendingPathComponent("../../../../../../../packages/brand/src/assets/logos/logomark-solid.svg")
    let data = try Data(contentsOf: url)
    header.update(tab: .init(tabId: 1, title: "Contact the team — Radius",
      favicons: ["data:image/svg+xml;base64," + data.base64EncodedString()]),
      cellId: "cell", dark: false, splitEnabled: true, closeEnabled: true)
    for dark in [true, false, true] {
      header.setPageAppearance(.init(argb: dark ? 0xff202020 : 0xffffffff))
      let bitmap = NSBitmapImageRep(cgImage: try XCTUnwrap(header.dragImage(in: header.bounds, scale: 2)))
      let center = try XCTUnwrap(bitmap.colorAt(x: 40, y: 37)?.usingColorSpace(.sRGB))
      XCTAssertGreaterThan(center.alphaComponent, 0.9)
      if dark { XCTAssertGreaterThan(center.redComponent, 0.9) }
      else { XCTAssertLessThan(center.redComponent, 0.2) }
      if let directory = ProcessInfo.processInfo.environment["RADIUS_PANE_FAVICON_RENDER_DIR"] {
        let preview = NSImage(size: bitmap.size, flipped: false) { bounds in
          (dark ? NSColor(white: 32 / 255, alpha: 1) : .white).setFill(); bounds.fill()
          NSImage(cgImage: bitmap.cgImage!, size: bitmap.size).draw(in: bounds,
            from: .zero, operation: .sourceOver, fraction: 1)
          return true
        }
        let rendered = try XCTUnwrap(NSBitmapImageRep(data: XCTUnwrap(preview.tiffRepresentation)))
        try XCTUnwrap(rendered.representation(using: .png, properties: [:])).write(to:
          URL(fileURLWithPath: directory).appendingPathComponent("favicon-\(dark ? "dark" : "light").png"))
      }
    }
    XCTAssertFalse(window.isVisible, "Pixel verification does not show windows on the user's display")
  }
}
