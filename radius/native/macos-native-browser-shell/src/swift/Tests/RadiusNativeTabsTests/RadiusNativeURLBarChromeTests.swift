import CoreGraphics
import Foundation
import XCTest
@testable import RadiusNativeTabs

/// Value/path/identity checks only: no NSView, window, clipboard or browser data.
final class RadiusNativeURLBarChromeTests: XCTestCase {
  func testPopupSiteInfoStaysVisibleWithoutGlassOrFocusHint() {
    for hovered in [false, true] { for focused in [false, true] {
      var state = RadiusNativeURLBarVisibility()
      state.pagePopup = true; state.hovered = hovered; state.focused = focused
      XCTAssertTrue(state.actionsVisible)
      XCTAssertFalse(state.backgroundVisible)
      XCTAssertFalse(state.hintVisible(shortcutsEnabled: true, zoomVisible: false))
      state.hidden = true
      XCTAssertFalse(state.actionsVisible)
    }}
  }

  func testIdleURLBarShowsOnlyActivePaneHint() {
    let state = RadiusNativeURLBarVisibility()
    XCTAssertFalse(state.actionsVisible)
    XCTAssertFalse(state.backgroundVisible)
    XCTAssertTrue(state.hintVisible(shortcutsEnabled: true, zoomVisible: false))
    XCTAssertFalse(state.hintVisible(shortcutsEnabled: false, zoomVisible: false))
    XCTAssertFalse(state.hintVisible(shortcutsEnabled: true, zoomVisible: true))
  }

  func testVisibilityCoversEveryHoverFocusMenuPendingInstallCombination() {
    for bits in 0..<128 {
      var state = RadiusNativeURLBarVisibility()
      state.hovered = bits & 1 != 0; state.focused = bits & 2 != 0
      state.bookmarkPopoverActive = bits & 4 != 0; state.splitMenuOpen = bits & 8 != 0
      state.siteMenuOpen = bits & 16 != 0; state.permissionPending = bits & 32 != 0
      state.installAvailable = bits & 64 != 0
      XCTAssertEqual(state.actionsVisible, bits != 0)
      XCTAssertEqual(state.backgroundVisible, bits & 7 != 0)
      XCTAssertEqual(state.hintVisible(shortcutsEnabled: true, zoomVisible: false), bits == 0)
      for hidden in [false, true] { for editing in [false, true] {
        var next = state; next.hidden = hidden; next.editorActive = editing
        XCTAssertEqual(next.actionsVisible, !hidden && !editing && bits != 0)
        XCTAssertEqual(next.backgroundVisible, !hidden && !editing && bits & 7 != 0)
        XCTAssertEqual(next.hintVisible(shortcutsEnabled: true, zoomVisible: false), !hidden && !editing && bits == 0)
      }}
    }
  }

  func testMenuHoldsActionsWithoutInventingWholeBarHover() {
    var state = RadiusNativeURLBarVisibility()
    state.splitMenuOpen = true
    XCTAssertTrue(state.actionsVisible); XCTAssertFalse(state.backgroundVisible)
    state.splitMenuOpen = false; state.siteMenuOpen = true
    XCTAssertTrue(state.actionsVisible); XCTAssertFalse(state.backgroundVisible)
    state.siteMenuOpen = false; state.permissionPending = true
    XCTAssertTrue(state.actionsVisible); XCTAssertFalse(state.backgroundVisible)
    state.permissionPending = false; state.installAvailable = true
    XCTAssertTrue(state.actionsVisible); XCTAssertFalse(state.backgroundVisible)
    state.installAvailable = false; state.bookmarkPopoverActive = true
    XCTAssertTrue(state.actionsVisible); XCTAssertTrue(state.backgroundVisible)
    state.bookmarkPopoverActive = false
    XCTAssertFalse(state.actionsVisible); XCTAssertFalse(state.backgroundVisible)
  }

  func testKeyboardFocusRevealsActionsWithoutPointerHover() {
    var state = RadiusNativeURLBarVisibility(); state.focused = true
    XCTAssertFalse(state.hovered); XCTAssertTrue(state.actionsVisible)
    XCTAssertTrue(state.backgroundVisible)
    XCTAssertFalse(state.hintVisible(shortcutsEnabled: true, zoomVisible: false))
    state.focused = false; XCTAssertFalse(state.actionsVisible)
  }

  func testLightAndDarkPalettesRetainProductionSRGBValues() {
    let light = RadiusNativeURLBarTheme(), dark = RadiusNativeURLBarTheme(dark: true)
    XCTAssertEqual(light.primary, .rgb255(23, 23, 23))
    XCTAssertEqual(light.muted, .rgb255(115, 115, 115))
    XCTAssertEqual(light.disabled, .rgb255(163, 163, 163))
    XCTAssertEqual(light.hover, .rgb255(15, 23, 42).withAlpha(0.05))
    XCTAssertEqual(light.chrome, .rgb255(252, 252, 251))
    XCTAssertEqual(dark.primary, .rgb255(245, 245, 245))
    XCTAssertEqual(dark.muted, .rgb255(163, 163, 163))
    XCTAssertEqual(dark.disabled, .rgb255(82, 82, 82))
    XCTAssertEqual(dark.hover, .white.withAlpha(0.08))
    XCTAssertEqual(dark.chrome, .rgb255(16, 16, 22).withAlpha(0.48))
  }

  func testPrivatePaletteUsesExplicitPaneStateInBothAppearances() {
    for dark in [false, true] {
      let value = RadiusNativeURLBarTheme(dark: dark, privateBrowsing: true)
      XCTAssertEqual(value.primary, .rgb255(250, 248, 255))
      XCTAssertEqual(value.muted, .rgb255(214, 207, 244).withAlpha(0.66))
      XCTAssertEqual(value.disabled, .rgb255(214, 207, 244).withAlpha(0.34))
      XCTAssertEqual(value.hover, .white.withAlpha(0.09))
      XCTAssertEqual(value.subtleBorder, .rgb255(213, 204, 255).withAlpha(0.14))
      XCTAssertEqual(value.badgeBackground, .rgb255(185, 167, 255))
      XCTAssertEqual(value.badgeForeground, .rgb255(17, 16, 25))
      XCTAssertEqual(value.chrome, dark ? .rgb255(17, 16, 25).withAlpha(0.54) : .rgb255(20, 19, 28).withAlpha(0.5))
    }
  }

  func testActionPaintUsesProductionDisabledAndOpenMenuRules() {
    let theme = RadiusNativeURLBarTheme()
    for kind in RadiusNativeURLBarActionKind.allCases {
      let disabled = RadiusNativeURLBarActionPaint.resolve(kind: kind, theme: theme,
        enabled: false, hovered: true, menuOpen: false, bookmarked: false)
      XCTAssertEqual(disabled.foreground, kind == .install ? theme.muted : theme.disabled)
      XCTAssertEqual(disabled.background, .clear)
      XCTAssertEqual(disabled.opacity, kind == .install ? 0.6 : 1)
      let menu = RadiusNativeURLBarActionPaint.resolve(kind: kind, theme: theme,
        enabled: false, hovered: false, menuOpen: true, bookmarked: false)
      XCTAssertEqual(menu.background, theme.hover)
      XCTAssertEqual(menu.foreground, kind == .install ? theme.muted : theme.primary)
    }
  }

  func testBookmarkFillStrokeAndEmphasisDoNotInventHoverBackground() {
    let theme = RadiusNativeURLBarTheme(dark: true)
    let saved = RadiusNativeURLBarActionPaint.resolve(kind: .bookmark, theme: theme,
      enabled: true, hovered: false, menuOpen: false, bookmarked: true)
    XCTAssertTrue(saved.filled); XCTAssertEqual(saved.strokeWidth, 1.5)
    XCTAssertEqual(saved.foreground, theme.primary); XCTAssertEqual(saved.background, .clear)
    let plain = RadiusNativeURLBarActionPaint.resolve(kind: .bookmark, theme: theme,
      enabled: true, hovered: false, menuOpen: false, bookmarked: false)
    XCTAssertFalse(plain.filled); XCTAssertEqual(plain.strokeWidth, 1.75)
    XCTAssertEqual(plain.foreground, theme.muted)
  }

  func testActionsChooseExactNativeAssetAndStrokeContracts() {
    XCTAssertEqual(RadiusNativeURLBarActionKind.install.glyph, .addressDownload)
    XCTAssertEqual(RadiusNativeURLBarActionKind.bookmark.glyph, .addressBookmark)
    XCTAssertEqual(RadiusNativeURLBarActionKind.split.glyph, .addressSplit)
    XCTAssertEqual(RadiusNativeURLBarActionKind.site.glyph, .addressSettings)
    XCTAssertEqual(RadiusNativeURLBarActionKind.install.strokeWidth(bookmarked: false), 2)
    XCTAssertEqual(RadiusNativeURLBarActionKind.split.strokeWidth(bookmarked: false), 1.8)
    XCTAssertEqual(RadiusNativeURLBarActionKind.site.strokeWidth(bookmarked: false), 0)
    XCTAssertEqual(RadiusNativeTabChromeGlyph.addressSettings.viewBox, 256)
    XCTAssertTrue(RadiusNativeTabChromeGlyph.addressSettings.filled)
    XCTAssertEqual(RadiusNativeTabChromeGlyph.privateHatGlasses.viewBox, 24)
  }

  func testSplitSharesNavigationGlyphSizeAndOtherActionsStayCentered() {
    let split = RadiusNativeURLBarActionKind.split
    XCTAssertEqual(split.glyphViewport, CGSize(width: 20, height: 20))
    for kind in RadiusNativeURLBarActionKind.allCases {
      XCTAssertEqual(kind.glyphFrame(in: CGRect(x: 0, y: 0, width: 24, height: 24)),
        kind == .split ? CGRect(x: 2, y: 2, width: 20, height: 20) : CGRect(x: 4, y: 4, width: 16, height: 16))
      XCTAssertEqual(kind.glyphFrame(in: CGRect(x: 2.5, y: 8.5, width: 24, height: 24)),
        kind == .split ? CGRect(x: 4.5, y: 10.5, width: 20, height: 20) : CGRect(x: 6.5, y: 12.5, width: 16, height: 16))
    }
  }

  func testNewGeneratedPathsHaveFiniteGeometryWithinSourceViewBoxes() {
    for glyph in [RadiusNativeTabChromeGlyph.addressSplit, .addressBookmark, .addressDownload,
                  .addressSearch, .addressSettings, .privateHatGlasses] {
      let path = glyph.path(), bounds = path.boundingBoxOfPath
      XCTAssertFalse(path.isEmpty)
      XCTAssertTrue(bounds.minX.isFinite && bounds.minY.isFinite && bounds.width.isFinite && bounds.height.isFinite)
      XCTAssertGreaterThanOrEqual(bounds.minX, -0.001); XCTAssertGreaterThanOrEqual(bounds.minY, -0.001)
      XCTAssertLessThanOrEqual(bounds.maxX, glyph.viewBox+0.001)
      XCTAssertLessThanOrEqual(bounds.maxY, glyph.viewBox+0.001)
    }
    XCTAssertEqual(RadiusNativeTabChromeGlyph.addressSplit.path().boundingBoxOfPath,
      CGRect(x: 3, y: 3, width: 18, height: 18))
    let settings = RadiusNativeTabChromeGlyph.addressSettings.path()
    XCTAssertTrue(settings.contains(CGPoint(x: 40, y: 80)))
    XCTAssertFalse(settings.contains(CGPoint(x: 104, y: 80)), "The slider hole retains nonzero fill winding")
  }

  func testTargetIdentitySeparatesTabCellNilEmptyAndDelimiterCases() {
    let targets: [RadiusNativeURLBarTarget] = [
      .init(tabID: 1, cellID: nil), .init(tabID: 1, cellID: ""), .init(tabID: 1, cellID: "n"),
      .init(tabID: 1, cellID: "s1:n"), .init(tabID: 2, cellID: nil), .init(tabID: 1, cellID: "😀:split")]
    XCTAssertEqual(Set(targets.map(\.identity)).count, targets.count)
    XCTAssertEqual(Set(targets.flatMap { target in RadiusNativeURLBarActionKind.allCases.map { target.identity(for: $0) } }).count, targets.count*4)
  }

  func testBindingIdentityRejectsABAReuseAndDetachedOwners() {
    let target = RadiusNativeURLBarTarget(tabID: 7, cellID: "left")
    var binding = RadiusNativeURLBarBindingIdentity()
    XCTAssertNil(binding.identity)
    binding.bind(target); let first = binding.identity
    binding.bind(target); XCTAssertEqual(binding.identity, first, "Ordinary layout retains a held press")
    binding.bind(.init(tabID: 8, cellID: "right")); XCTAssertNotEqual(binding.identity, first)
    binding.bind(target); XCTAssertNotEqual(binding.identity, first)
    let rebound = binding.identity
    binding.bind(nil); XCTAssertNil(binding.identity)
    binding.bind(target); XCTAssertNotEqual(binding.identity, rebound)
    var otherOwner = RadiusNativeURLBarBindingIdentity(); otherOwner.bind(target)
    XCTAssertNotEqual(otherOwner.identity, first)
  }

  func testHeldActionCannotDispatchAfterTabOrPaneRebinding() {
    var binding = RadiusNativeURLBarBindingIdentity(), fence = RadiusNativeControlActivationFence()
    binding.bind(.init(tabID: 7, cellID: "left"))
    let held = binding.identity!+":bookmark"
    fence.begin(identity: held)
    XCTAssertTrue(fence.permits(currentIdentity: held, requestedIdentity: held))
    binding.bind(.init(tabID: 7, cellID: "right"))
    let current = binding.identity!+":bookmark"
    XCTAssertFalse(fence.permits(currentIdentity: current, requestedIdentity: current))
    binding.bind(.init(tabID: 7, cellID: "left"))
    let returned = binding.identity!+":bookmark"
    XCTAssertFalse(fence.permits(currentIdentity: returned, requestedIdentity: returned))
    fence.finish()
    XCTAssertTrue(fence.permits(currentIdentity: returned, requestedIdentity: returned))
  }
}
