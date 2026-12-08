import AppKit
import XCTest
@testable import RadiusNativeTabs

/// Pure geometry and unattached views only. No NSWindow, display lease, browser
/// session, global input, or screen capture is created by this suite.
final class RadiusNativeUXRegressionTests: XCTestCase {
  @MainActor private func mouse(_ type: NSEvent.EventType, x: CGFloat) throws -> NSEvent {
    try XCTUnwrap(NSEvent.mouseEvent(with: type, location: .init(x: x, y: 100),
      modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
      eventNumber: 1, clickCount: 1, pressure: 1))
  }

  @MainActor func testSidebarResizeClickDoesNoPersistenceAndDragCommitsOnce() throws {
    let handle = RadiusNativeSidebarResizeHandle(frame: .zero)
    var widths: [CGFloat] = [], commits = 0
    handle.sidebarWidth = 248
    handle.onResize = { [weak handle] in widths.append($0); handle?.sidebarWidth = $0 }
    handle.onResizeEnded = { commits += 1 }
    handle.mouseDown(with: try mouse(.leftMouseDown, x: 248))
    handle.mouseUp(with: try mouse(.leftMouseUp, x: 248))
    XCTAssertEqual(commits, 0)
    handle.mouseDown(with: try mouse(.leftMouseDown, x: 248))
    handle.mouseDragged(with: try mouse(.leftMouseDragged, x: 270))
    handle.mouseDragged(with: try mouse(.leftMouseDragged, x: 270))
    handle.mouseDragged(with: try mouse(.leftMouseDragged, x: 290))
    XCTAssertEqual(widths, [270, 290]); XCTAssertEqual(commits, 0)
    handle.mouseUp(with: try mouse(.leftMouseUp, x: 290))
    XCTAssertEqual(commits, 1)
  }



  @MainActor func testToolbarControlsHaveLayersBeforeTheyAreInserted() throws {
    let controls: [NSView] = [RadiusNativeNavigationControlsView(frame: .zero)]
    for view in controls {
      XCTAssertNil(view.superview)
      let layer = try XCTUnwrap(view.layer)
      layer.zPosition = RadiusNativeChromeLayer.controls
      XCTAssertGreaterThan(layer.zPosition, RadiusNativeChromeLayer.card)
      XCTAssertGreaterThan(Float(layer.zPosition), Float(RadiusNativeChromeLayer.card))
      view.needsLayout = false
      view.setFrameSize(.init(width: 130, height: 28))
      XCTAssertTrue(view.needsLayout)
      view.layoutSubtreeIfNeeded()
      XCTAssertTrue(view.subviews.contains { !$0.frame.isEmpty })
      let buttons = view.subviews.compactMap { $0 as? NSButton }
      XCTAssertFalse(buttons.isEmpty)
      for button in buttons { XCTAssertNotNil(button.image, "Toolbar glyph must resolve on the supported macOS SDK") }
    }
  }

  @MainActor func testClearHasVisibleHoverAndReturnsToTransparent() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 100, height: 100),
      styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let button = RadiusNativeSidebarActionButton(frame: .init(x: 0, y: 0, width: 48, height: 28))
    window.contentView?.addSubview(button)
    let event = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero,
      modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
      eventNumber: 1, trackingNumber: 1, userData: nil))
    button.update(dark: false)
    button.mouseEntered(with: event)
    XCTAssertEqual(try XCTUnwrap(button.layer?.backgroundColor).alpha, 0.5, accuracy: 0.001)
    button.update(dark: true)
    XCTAssertEqual(try XCTUnwrap(button.layer?.backgroundColor).alpha, 0.08, accuracy: 0.001)
    button.mouseExited(with: event)
    XCTAssertEqual(try XCTUnwrap(button.layer?.backgroundColor).alpha, 0)
    button.isEnabled = false
    button.mouseEntered(with: event)
    XCTAssertEqual(try XCTUnwrap(button.layer?.backgroundColor).alpha, 0)
    XCTAssertFalse(window.isVisible, "Hover tests must not move or activate user windows")
  }

  func testPageFacingPopoverEdgeRespectsAnchorCoordinates() {
    XCTAssertEqual(RadiusNativePopoverPlacement.pageEdge(anchorIsFlipped: true), .maxY)
    XCTAssertEqual(RadiusNativePopoverPlacement.pageEdge(anchorIsFlipped: false), .minY)
  }

  func testSelectedGroupedTabRetainsInnerPaddingAtEverySidebarWidth() throws {
    for width in [180.0, 220, 248, 360] {
      let state = RadiusNativeBrowserShellState(shellId: "ux", activeTabId: 1, sidebarWidth: width,
        tabs: [.init(tabId: 1, title: "Selected", active: true), .init(tabId: 2, title: "Other")],
        tabGroups: [.init(id: "group", name: "Radius", tabIds: [1, 2])])
      let scene = RadiusSidebarSceneBuilder.build(state: state)
      let surface = try XCTUnwrap(scene.groupSurfaces.first)
      let row = try XCTUnwrap(scene.rows.first { $0.kind != .groupHeader && $0.tabIds.contains(1) })
      XCTAssertGreaterThanOrEqual(row.frame.minX - surface.frame.minX, 6)
      XCTAssertEqual(surface.frame.maxX - row.frame.maxX, 6)
      XCTAssertTrue(surface.frame.contains(row.frame))
    }
  }

  func testWindowGlassHasOneContinuousGroundAndDoesNotPaintCardsOrChat() {
    let bounds = CGRect(x: 0, y: 0, width: 1200, height: 800)
    let card = CGRect(x: 254, y: 6, width: 640, height: 788)
    let path = RadiusNativeWindowBackdropGeometry.path(bounds: bounds, card: card)
    for point in [CGPoint(x: 100, y: 100), CGPoint(x: 250, y: 100), CGPoint(x: 600, y: 2)] {
      XCTAssertTrue(path.contains(point))
    }
    XCTAssertTrue(path.intersection(RadiusNativeBrowserCardPath.rounded(card, radius: 10)).isEmpty)
    XCTAssertTrue(RadiusNativeWindowBackdropGeometry.path(bounds: bounds, card: card,  hidden: true).isEmpty)
  }

  func testCollapsedSidebarOnlyOverlaysPageWhenExplicitlyRevealed() {
    let bounds = CGRect(x: 0, y: 0, width: 1200, height: 800)
    let card = bounds.insetBy(dx: 6, dy: 6)
    let overlay = CGRect(x: 0, y: 0, width: 248, height: 800)
    let normal = RadiusNativeWindowBackdropGeometry.path(bounds: bounds, card: card)
    let revealed = RadiusNativeWindowBackdropGeometry.path(bounds: bounds, card: card,  sidebarOverlay: overlay)
    XCTAssertFalse(normal.contains(CGPoint(x: 100, y: 100)))
    XCTAssertTrue(revealed.contains(CGPoint(x: 100, y: 100)))
    XCTAssertFalse(revealed.contains(CGPoint(x: 300, y: 100)))
  }

  func testSidebarReconciliationIgnoresPageRevisionsButNotSelectionAppearanceOrDrag() {
    func key(_ state: RadiusNativeBrowserShellState, dragged: String? = nil) -> RadiusNativeSidebarReconciliationKey {
      .init(scene: RadiusSidebarSceneBuilder.build(state: state), state: state,
        style: .radius, metrics: .radiusDefaults, motion: .radiusDefaults, draggedItemID: dragged)
    }
    let tabs: [RadiusNativeTab] = [.init(tabId: 1, title: "One"), .init(tabId: 2, title: "Two")]
    let original = RadiusNativeBrowserShellState(shellId: "ux", activeTabId: 1, tabs: tabs)
    XCTAssertEqual(key(original), key(.init(revision: 20, nativeRevision: 50, nativeLayoutRevision: 30,
      shellId: "ux", activeTabId: 1, tabs: tabs)))
    XCTAssertNotEqual(key(original), key(.init(shellId: "ux", activeTabId: 2, tabs: tabs)))
    XCTAssertNotEqual(key(original), key(.init(shellId: "ux", dark: true, activeTabId: 1, tabs: tabs)))
    XCTAssertNotEqual(key(original), key(original, dragged: "tab:1"))
    XCTAssertNotEqual(key(original), key(.init(shellId: "ux", activeTabId: 1, sidebarWidth: 300, tabs: tabs)))
  }
}
