import AppKit
import XCTest
@testable import RadiusNativeTabs

/// Composited color checks, not a replacement for live material/video review.
final class RadiusNativeGroupContrastTests: XCTestCase {
  private func over(_ foreground: RadiusNativeRGBA, _ background: RadiusNativeRGBA) -> RadiusNativeRGBA {
    let a = foreground.alpha
    return .init(red: foreground.red*a + background.red*(1-a),
      green: foreground.green*a + background.green*(1-a),
      blue: foreground.blue*a + background.blue*(1-a))
  }

  private func luminance(_ color: RadiusNativeRGBA) -> Double {
    func linear(_ c: Double) -> Double { c <= 0.04045 ? c/12.92 : pow((c+0.055)/1.055, 2.4) }
    return 0.2126*linear(color.red) + 0.7152*linear(color.green) + 0.0722*linear(color.blue)
  }

  private func contrast(_ a: RadiusNativeRGBA, _ b: RadiusNativeRGBA) -> Double {
    let first = luminance(a), second = luminance(b)
    return (max(first, second)+0.05)/(min(first, second)+0.05)
  }

  func testFolderAndTabTextContrastAgainstTheSidebarItself() {
    let samples: [(Bool, [RadiusNativeRGBA])] = [
      (false, [.rgb255(236,236,240), .rgb255(233,224,249), .rgb255(220,240,235), .rgb255(248,231,218)]),
      (true, [.rgb255(42,42,46), .rgb255(48,42,60), .rgb255(35,53,49), .rgb255(57,43,36)]),
    ]
    for (dark, backgrounds) in samples {
      for background in backgrounds {
        let foreground = RadiusNativeGroupHeaderPalette.foreground(dark: dark)
        XCTAssertGreaterThan(contrast(foreground, background), 4.5)
        let tab = RadiusNativeTabAppearance.radiusDefaults.activeText(dark: dark)
        let activeContrast = contrast(over(tab, background), background)
        XCTAssertGreaterThan(activeContrast, 4.5)
        let inactive = RadiusNativeTabAppearance.radiusDefaults.inactiveText(dark: dark)
        let inactiveContrast = contrast(over(inactive, background), background)
        XCTAssertGreaterThan(inactiveContrast, 3)
        XCTAssertLessThan(inactiveContrast, activeContrast)
      }
    }
  }

  func testOpaqueAccessibilityGroundRemainsRecessedAndReadable() {
    for dark in [false, true] {
      let group = RadiusNativeGroupHeaderPalette.container(dark: dark, opaque: true)
      XCTAssertEqual(group.alpha, 1)
      let sidebar = dark ? RadiusNativeRGBA.rgb255(30,30,32) : .rgb255(246,246,248)
      XCTAssertLessThan(luminance(group), luminance(sidebar))
      XCTAssertGreaterThan(contrast(RadiusNativeGroupHeaderPalette.foreground(dark: dark), group), 4.5)
      XCTAssertNotEqual(group, RadiusNativeTabAppearance.radiusDefaults.activeSurface(dark: dark))
      XCTAssertGreaterThan(contrast(RadiusNativeTabAppearance.radiusDefaults.activeSurface(dark: dark), group), 1.3)
    }
  }

  func testSelectedTabRetainsIndependentRaisedSurface() {
    for dark in [false, true] {
      let selected = RadiusNativeTabVisualResolver.resolve(active: true, hovered: false,
        focused: false, dark: dark, supportsClose: true, loading: false)
      XCTAssertEqual(selected.backgroundColor, RadiusNativeTabAppearance.radiusDefaults.activeSurface(dark: dark))
      XCTAssertNotEqual(selected.backgroundColor, RadiusNativeGroupHeaderPalette.container(dark: dark))
    }
  }

  func testLiveLayerLeavesTheProfileVisibleInEveryAccessibilityMode() async {
    await MainActor.run {
      let view = RadiusNativeGroupSurfaceView(frame: .init(x: 0, y: 0, width: 240, height: 140))
      for dark in [false, true] {
        view.configure(dark: dark, appearance: .radiusDefaults, cornerRadius: 16)
        for (reduceTransparency, increaseContrast) in [(false,false), (true,false), (false,true), (true,true), (false,false)] {
          view.applyEnvironment(reduceTransparency: reduceTransparency, increaseContrast: increaseContrast)
          XCTAssertNil(view.layer?.backgroundColor)
          XCTAssertNil(view.layer?.borderColor)
          XCTAssertEqual(view.layer?.borderWidth, 0)
          XCTAssertEqual(view.layer?.cornerRadius, 16)
          XCTAssertEqual(view.layer?.shadowOpacity, 0)
        }
      }
      XCTAssertNil(view.window, "Layer checks must not open a window or affect user focus")
    }
  }
}
