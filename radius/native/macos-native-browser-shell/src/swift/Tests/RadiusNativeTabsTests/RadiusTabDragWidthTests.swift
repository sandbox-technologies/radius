import AppKit
import XCTest
@testable import RadiusNativeTabs

final class RadiusTabDragWidthTests: XCTestCase {
  private func rows(in view: NSView) -> [RadiusNativeTabRowView] {
    view.subviews.flatMap { (($0 as? RadiusNativeTabRowView).map { [$0] } ?? []) + rows(in: $0) }
  }

  private func event(_ type: NSEvent.EventType, at point: CGPoint) -> NSEvent {
    NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: 0,
      windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
  }

  @MainActor
  func testWidthAcrossRowGroupAndPinnedBoundariesIsContinuousAndDoesNotRestartOnPointerMoves() throws {
    for (sourceKind, targetKind) in [("normal", "pinned"), ("pinned", "normal"),
      ("normal", "grouped"), ("grouped", "normal"), ("normal", "normal")] {
      _ = NSApplication.shared
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 700),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let host = NSView(frame: window.contentView!.bounds)
      window.contentView!.addSubview(host)
      var time = 0.0
      let clock = RadiusRowAnimationClock(now: { time }, automaticallyDriven: false)
      let coordinator = RadiusTabMotionCoordinator(rowClock: clock)
      let state = RadiusNativeBrowserShellState(shellId: "drag-width", activeTabId: 3, tabs: [
        .init(tabId: 1, title: "Pinned", pinned: true), .init(tabId: 2, title: "Normal"),
        .init(tabId: 3, title: "Dragged", active: true, pinned: sourceKind == "pinned"),
      ], tabGroups: sourceKind == "grouped" || targetKind == "grouped"
        ? [.init(id: "g", name: "Group", tabIds: [sourceKind == "grouped" ? 3 : 2])] : [])
      let controller = RadiusNativeBrowserShellController(sourceView: host, state: state,
        intentDelivery: .legacyJSON { _ in }, motionCoordinator: coordinator)
      controller.debugSetReducedMotion(false)
      XCTAssertTrue(controller.attach())
      defer { controller.detach() }
      window.contentView!.layoutSubtreeIfNeeded()
      let source = try XCTUnwrap(rows(in: window.contentView!).first {
        $0.item.kind != .groupHeader && $0.item.tabIds == [3]
      })
      let target = try XCTUnwrap(rows(in: window.contentView!).first {
        $0.item.kind != .groupHeader && $0.item.tabIds == [targetKind == "pinned" ? 1 : 2]
      })
      let sourceWidth = source.frame.width
      let press = source.convert(CGPoint(x: 20, y: 17), to: nil)
      let destination = target.convert(CGPoint(x: target.bounds.maxX - 10, y: target.bounds.midY), to: nil)
      source.mouseDown(with: event(.leftMouseDown, at: press))
      source.mouseDragged(with: event(.leftMouseDragged, at: destination))
      let ghost = try XCTUnwrap(rows(in: window.contentView!).first { $0.item.id.hasPrefix("drag-ghost:") })
      let targetWidth = try XCTUnwrap(controller.debugDragTargetFrame).width
      let crossesPinnedBoundary = (sourceKind == "pinned") != (targetKind == "pinned")
      if crossesPinnedBoundary {
        XCTAssertNotEqual(sourceWidth, targetWidth)
      } else {
        XCTAssertEqual(sourceWidth, targetWidth, "Flat folder rows share ordinary tab width")
      }
      XCTAssertEqual(ghost.frame.width, sourceWidth, accuracy: 0.001, "First projection must not snap the width")
      time = 0.04; clock.advance()
      let halfwayWidth = ghost.frame.width
      if crossesPinnedBoundary {
        XCTAssertGreaterThan(halfwayWidth, min(sourceWidth, targetWidth))
        XCTAssertLessThan(halfwayWidth, max(sourceWidth, targetWidth))
      } else { XCTAssertEqual(halfwayWidth, sourceWidth, "Ordinary reordering must keep its width") }
      for dy in [1.0, 2, 3] {
        let moved = CGPoint(x: destination.x - dy, y: destination.y + dy)
        source.mouseDragged(with: event(.leftMouseDragged, at: moved))
        XCTAssertEqual(ghost.frame.width, halfwayWidth, accuracy: 0.001, "Pointer updates cannot snap or restart size")
        if targetKind == "pinned" {
          let pointer = try XCTUnwrap(ghost.superview).convert(moved, from: nil)
          // The replica's origin snaps to whole device pixels, so its centre
          // may sit up to half a pixel from a fractional pointer.
          let pixel = 0.5 / window.backingScaleFactor + 0.001
          XCTAssertEqual(ghost.frame.midX, pointer.x, accuracy: pixel)
          XCTAssertEqual(ghost.frame.midY, pointer.y, accuracy: pixel)
        }
      }
      time = 0.081; clock.advance()
      XCTAssertEqual(ghost.frame.width, targetWidth, accuracy: 0.001, "Width settles within shared interaction duration")
      source.mouseUp(with: event(.leftMouseUp, at: destination))
      time = 0.162; clock.advance()
      XCTAssertNil(ghost.superview)
      XCTAssertFalse(window.isVisible)
    }
  }
}
