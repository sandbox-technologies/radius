import Foundation
import XCTest
@testable import RadiusNativeTabs

private struct VisualFixture: Decodable {
  struct Row: Decodable {
    let nativeHeight: Double
    let nativeSpacing: Double
    let cornerRadius: Double
    let horizontalPadding: Double
    let iconSize: Double
    let groupedIconSize: Double
    let iconTitleGap: Double
    let closeControlSize: Double
    let trailingControlRightInset: Double
    let titleFontSize: Double
    let titleFontWeight: Int
  }

  struct Motion: Decodable {
    let rowDurationMilliseconds: Double
    let fastDurationMilliseconds: Double
    let collapseDurationMilliseconds: Double
    let springResponse: Double
    let springDampingRatio: Double
  }

  struct Shadow: Decodable {
    let offsetX: Double
    let offsetY: Double
    let blur: Double
    let color: [Double]
  }

  struct Palette: Decodable {
    let activeText: [Double]
    let inactiveText: [Double]
    let secondaryText: [Double]
    let mutedText: [Double]
    let hoverSurface: [Double]
    let activeSurface: [Double]
    let activeShadows: [Shadow]
  }

  struct Interaction: Decodable {
    let activeCloseVisibleAtRest: Bool
    let closeVisibleOnHover: Bool
    let closeVisibleWhileLoading: Bool
  }

  let version: Int
  let row: Row
  let motion: Motion
  let light: Palette
  let dark: Palette
  let interaction: Interaction
}

final class RadiusTabVisualStyleTests: XCTestCase {
  private func fixture() throws -> VisualFixture {
    let url = try XCTUnwrap(Bundle.module.resourceURL)
      .appendingPathComponent("Fixtures/tab-visual-conformance.json")
    return try JSONDecoder().decode(VisualFixture.self, from: Data(contentsOf: url))
  }

  private func assertColor(
    _ actual: RadiusNativeRGBA,
    equals expected: [Double],
    file: StaticString = #filePath,
    line: UInt = #line
  ) {
    XCTAssertEqual(expected.count, 4, file: file, line: line)
    guard expected.count == 4 else { return }
    XCTAssertEqual(actual.red * 255, expected[0], accuracy: 0.001, file: file, line: line)
    XCTAssertEqual(actual.green * 255, expected[1], accuracy: 0.001, file: file, line: line)
    XCTAssertEqual(actual.blue * 255, expected[2], accuracy: 0.001, file: file, line: line)
    XCTAssertEqual(actual.alpha, expected[3], accuracy: 0.001, file: file, line: line)
  }

  func testNativeVisualTokensMatchTheIndependentParityFixture() throws {
    let fixture = try fixture()
    let style = RadiusNativeTabStyle.radius
    let row = fixture.row

    XCTAssertEqual(fixture.version, 2)
    XCTAssertEqual(style.metrics.rowHeight, row.nativeHeight)
    XCTAssertEqual(style.metrics.rowSpacing, row.nativeSpacing)
    XCTAssertEqual(style.metrics.rowCornerRadius, row.cornerRadius)
    XCTAssertEqual(style.appearance.rowHorizontalPadding, row.horizontalPadding)
    XCTAssertEqual(style.appearance.iconSize, row.iconSize)
    XCTAssertEqual(style.appearance.groupedIconSize, row.groupedIconSize)
    XCTAssertEqual(style.appearance.iconTitleGap, row.iconTitleGap)
    XCTAssertEqual(style.appearance.closeControlSize, row.closeControlSize)
    XCTAssertEqual(
      style.appearance.trailingControlRightInset,
      row.trailingControlRightInset
    )
    XCTAssertEqual(style.appearance.tabTitleFontSize, row.titleFontSize)
    XCTAssertEqual(row.titleFontWeight, 400)

    XCTAssertEqual(style.motion.rowDurationMilliseconds, fixture.motion.rowDurationMilliseconds)
    XCTAssertEqual(style.motion.fastDurationMilliseconds, fixture.motion.fastDurationMilliseconds)
    XCTAssertEqual(
      style.motion.collapseDurationMilliseconds,
      fixture.motion.collapseDurationMilliseconds
    )
    XCTAssertEqual(style.motion.springResponse, fixture.motion.springResponse)
    XCTAssertEqual(style.motion.springDampingRatio, fixture.motion.springDampingRatio)

    assertColor(style.appearance.lightActiveText, equals: fixture.light.activeText)
    assertColor(style.appearance.lightInactiveText, equals: fixture.light.inactiveText)
    assertColor(style.appearance.lightSecondaryText, equals: fixture.light.secondaryText)
    assertColor(style.appearance.lightMutedText, equals: fixture.light.mutedText)
    assertColor(style.appearance.lightHoverSurface, equals: fixture.light.hoverSurface)
    assertColor(style.appearance.lightActiveSurface, equals: fixture.light.activeSurface)
    XCTAssertEqual(style.appearance.lightActiveShadows.count, fixture.light.activeShadows.count)
    for (actual, expected) in zip(
      style.appearance.lightActiveShadows,
      fixture.light.activeShadows
    ) {
      XCTAssertEqual(actual.offsetX, expected.offsetX)
      XCTAssertEqual(actual.offsetY, expected.offsetY)
      XCTAssertEqual(actual.blur, expected.blur)
      assertColor(actual.color, equals: expected.color)
    }

    assertColor(style.appearance.darkActiveText, equals: fixture.dark.activeText)
    assertColor(style.appearance.darkInactiveText, equals: fixture.dark.inactiveText)
    assertColor(style.appearance.darkSecondaryText, equals: fixture.dark.secondaryText)
    assertColor(style.appearance.darkMutedText, equals: fixture.dark.mutedText)
    assertColor(style.appearance.darkHoverSurface, equals: fixture.dark.hoverSurface)
    assertColor(style.appearance.darkActiveSurface, equals: fixture.dark.activeSurface)
    XCTAssertEqual(style.appearance.darkActiveShadows.count, fixture.dark.activeShadows.count)
    for (actual, expected) in zip(
      style.appearance.darkActiveShadows,
      fixture.dark.activeShadows
    ) {
      XCTAssertEqual(actual.offsetX, expected.offsetX)
      XCTAssertEqual(actual.offsetY, expected.offsetY)
      XCTAssertEqual(actual.blur, expected.blur)
      assertColor(actual.color, equals: expected.color)
    }
  }

  func testVisualResolverKeepsActiveCloseHiddenUntilInteraction() throws {
    let interaction = try fixture().interaction
    let rest = RadiusNativeTabVisualResolver.resolve(
      active: true,
      hovered: false,
      focused: false,
      dark: false,
      supportsClose: true,
      loading: false
    )
    let hover = RadiusNativeTabVisualResolver.resolve(
      active: true,
      hovered: true,
      focused: false,
      dark: false,
      supportsClose: true,
      loading: false
    )
    let loading = RadiusNativeTabVisualResolver.resolve(
      active: true,
      hovered: true,
      focused: false,
      dark: false,
      supportsClose: true,
      loading: true
    )

    XCTAssertEqual(rest.closeVisible, interaction.activeCloseVisibleAtRest)
    XCTAssertEqual(hover.closeVisible, interaction.closeVisibleOnHover)
    XCTAssertEqual(loading.closeVisible, interaction.closeVisibleWhileLoading)
    XCTAssertEqual(rest.textColor, RadiusNativeTabAppearance.radiusDefaults.lightActiveText)
    XCTAssertEqual(rest.shadows.count, 2)
  }

  func testFallbackFaviconMatchesRadiusChipGeometryAndPalette() {
    let inactive = RadiusNativeFaviconFallbackResolver.resolve(
      active: false,
      dark: false,
      containerSize: 18
    )
    XCTAssertEqual(inactive.containerSize, 18)
    XCTAssertEqual(inactive.cornerRadius, 4)
    XCTAssertEqual(inactive.dotDiameter, 9.6)
    XCTAssertEqual(inactive.backgroundColor, .black.withAlpha(0.06))
    XCTAssertEqual(inactive.dotColor, .rgb255(105, 109, 113, alpha: 0.30))

    let active = RadiusNativeFaviconFallbackResolver.resolve(
      active: true,
      dark: false,
      containerSize: 18
    )
    XCTAssertEqual(active, inactive, "Selecting a tab must not recolor its placeholder")

    let dark = RadiusNativeFaviconFallbackResolver.resolve(
      active: false,
      dark: true,
      containerSize: 16
    )
    XCTAssertEqual(dark.containerSize, 16)
    XCTAssertEqual(dark.backgroundColor, .white.withAlpha(0.08))
    XCTAssertEqual(dark.dotColor, .rgb255(130, 135, 140, alpha: 0.30))
    XCTAssertEqual(dark, RadiusNativeFaviconFallbackResolver.resolve(
      active: true, dark: true, containerSize: 16))
  }

  func testGlassPreservesAccentButSeparatesBackgroundTintAndOpacity() {
    let accent = RadiusNativeRGBA.rgb255(124, 92, 255)
    let theme = RadiusNativeWindowGlassTheme(accentColor: accent)
    XCTAssertEqual(theme.accentColor, accent)
    XCTAssertNotEqual(theme.glassTintColor, accent)
    let light = theme.paint(dark: false, active: true, reduceTransparency: false, increaseContrast: false)
    let dark = theme.paint(dark: true, active: true, reduceTransparency: false, increaseContrast: false)
    XCTAssertEqual(light.tintStops.first?.alpha, 0.12)
    XCTAssertEqual(dark.tintStops.first?.alpha, 0.096)
    XCTAssertNil(light.solidGround); XCTAssertNil(dark.solidGround)
  }
}
