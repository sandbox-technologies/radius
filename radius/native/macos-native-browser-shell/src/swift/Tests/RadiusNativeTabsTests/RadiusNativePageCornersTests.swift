import XCTest
import ElectronBrowser
@testable import RadiusNativeTabs

final class RadiusNativePageCornersTests: XCTestCase {
  func testFullHeightPageRoundsAllFourCorners() {
    XCTAssertEqual(RadiusNativePageCorners.radius(lowGraphics: false), 10)
    XCTAssertEqual(RadiusNativePageCorners.viewport(fullscreen: false, split: false, hasToolbar: false, lowGraphics: false), .init(radius: 10))
  }
  func testSplitGuestJoinsToolbarFlushAndRoundsTheBottomInsideItsBorder() {
    for hasToolbar in [false, true] {
      XCTAssertEqual(RadiusNativePageCorners.viewport(fullscreen: false, split: true, hasToolbar: hasToolbar, lowGraphics: false),
        .init(topLeft: 0, topRight: 0, bottomRight: 9, bottomLeft: 9))
    }
  }
  func testLegacyTopToolbarHasNoCurvedSeamAgainstThePage() {
    XCTAssertEqual(RadiusNativePageCorners.viewport(fullscreen: false, split: false, hasToolbar: true, lowGraphics: false),
      .init(topLeft: 0, topRight: 0, bottomRight: 10, bottomLeft: 10))
  }
  func testFullscreenAlwaysClearsCornerClipping() {
    for split in [false, true] {
      for toolbar in [false, true] {
        XCTAssertEqual(RadiusNativePageCorners.viewport(fullscreen: true, split: split, hasToolbar: toolbar, lowGraphics: false), .square)
      }
    }
  }
  func testLowGraphicsAlwaysClearsCornerClipping() {
    XCTAssertEqual(RadiusNativePageCorners.radius(lowGraphics: true), 0)
    for fullscreen in [false, true] {
      for split in [false, true] {
        for toolbar in [false, true] {
          XCTAssertEqual(RadiusNativePageCorners.viewport(fullscreen: fullscreen, split: split, hasToolbar: toolbar, lowGraphics: true), .square)
        }
      }
    }
  }
  func testRealFavoritesStillReserveTheirTileHeight() {
    let state = RadiusNativeBrowserShellState(shellId: "corners-test", tabs: [
      .init(tabId: 1, title: "Pinned", pinned: true), .init(tabId: 2, title: "Page")])
    let scene = RadiusSidebarSceneBuilder.build(state: state, style: .sidebarBrowser)
    XCTAssertEqual(scene.pinnedRows.count, 1)
    XCTAssertGreaterThan(scene.projectsHeaderTop, 92)
    XCTAssertLessThanOrEqual(scene.pinnedRows[0].frame.maxY, scene.projectsHeaderTop)
  }

  func testLowGraphicsDetectsSoftwareMetalRenderersAndRespectsEnvOverride() {
    XCTAssertTrue(RadiusNativeLowGraphics.isSoftwareMetalDevice(name: "llvmpipe (LLVM 19.1.1, 128 bits)"))
    XCTAssertTrue(RadiusNativeLowGraphics.isSoftwareMetalDevice(name: "XnuMetal"))
    XCTAssertTrue(RadiusNativeLowGraphics.isSoftwareMetalDevice(name: "SwiftShader Device"))
    XCTAssertFalse(RadiusNativeLowGraphics.isSoftwareMetalDevice(name: "Apple M4 Max"))
    XCTAssertFalse(RadiusNativeLowGraphics.isSoftwareMetalDevice(name: "Apple Paravirt"))
    XCTAssertFalse(RadiusNativeLowGraphics.isSoftwareMetalDevice(name: nil))

    XCTAssertTrue(RadiusNativeLowGraphics.resolve(envValue: "1", deviceName: "Apple M4 Max"))
    XCTAssertTrue(RadiusNativeLowGraphics.resolve(envValue: "true", deviceName: "Apple M4 Max"))
    XCTAssertFalse(RadiusNativeLowGraphics.resolve(envValue: "0", deviceName: "llvmpipe (LLVM 19.1.1)"))
    XCTAssertFalse(RadiusNativeLowGraphics.resolve(envValue: "false", deviceName: "XnuMetal"))
    XCTAssertTrue(RadiusNativeLowGraphics.resolve(envValue: nil, deviceName: "llvmpipe (LLVM 19.1.1)"))
    XCTAssertFalse(RadiusNativeLowGraphics.resolve(envValue: "", deviceName: "Apple M4 Max"))
  }
}
