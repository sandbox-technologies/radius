import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor final class RadiusNativeDragCanonicalGeometryTests: XCTestCase {
  func testMovingEmptyHeaderCannotCaptureNormalDrop() throws {
    for retainedPage in [false, true] {
      _ = NSApplication.shared
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 760),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      let root = try XCTUnwrap(window.contentView)
      let host = NSView(frame: root.bounds); root.addSubview(host)
      var time = 0.0
      let clock = RadiusRowAnimationClock(now: { time }, automaticallyDriven: false)
      var intents: [[String: Any]] = []
      func state(_ count: Int, _ revision: Int) -> RadiusNativeBrowserShellState {
        let active = min(count, 4)
        return .init(revision: revision, nativeRevision: revision, shellId: "canonical-drag", activeTabId: active,
          tabs: (1...count).map { .init(tabId: $0, title: "Tab \($0)", active: $0 == active) },
          tabGroups: [.init(id: "empty", name: "Empty project", tabIds: [], kind: "project-chat", emptyGroupOrderIndex: count)])
      }
      let controller = RadiusNativeBrowserShellController(sourceView: host, state: state(3, 1),
        intentDelivery: .legacyJSON { intents.append($0) },
        motionCoordinator: RadiusTabMotionCoordinator(rowClock: clock))
      controller.debugSetReducedMotion(false)
      XCTAssertTrue(controller.attach())
      if retainedPage { XCTAssertTrue(controller.setSpacePresented(true)) }
      defer { controller.detach(); window.close() }
      func rows(_ view: NSView) -> [RadiusNativeTabRowView] {
        view.subviews.flatMap { (($0 as? RadiusNativeTabRowView).map { [$0] } ?? []) + rows($0) }
      }
      root.layoutSubtreeIfNeeded()
      controller.update(state: state(7, 2), animated: true)
      let source = try XCTUnwrap(rows(root).first { $0.item.tabIds == [4] })
      let target = try XCTUnwrap(rows(root).first { $0.item.tabIds == [6] })
      let header = try XCTUnwrap(rows(root).first { $0.item.kind == .groupHeader })
      // Freeze an actual interrupted layout frame while the header crosses
      // tab 6. Keep a full row between it and the settled header so the
      // normal drop lies outside the folder's 18-point entry zone.
      XCTAssertLessThan(target.item.frame.maxY, header.item.frame.minY
        + RadiusTabInteractionPolicy.radius.groupTopEntryCenterInset)
      var drop: CGPoint?
      for tick in 1...80 {
        time = Double(tick) / 1000; clock.advance(); root.layoutSubtreeIfNeeded()
        let point = target.convert(.init(x: target.bounds.midX, y: target.bounds.midY + 1), to: nil)
        let bounds = header.convert(header.bounds, to: nil)
        if bounds.insetBy(dx: 0, dy: 6).contains(point) { drop = point; break }
      }
      let destination = try XCTUnwrap(drop, "Fixture must intersect the animated header")
      XCTAssertNotEqual(header.frame, header.item.frame)
      func event(_ type: NSEvent.EventType, _ point: CGPoint) -> NSEvent {
        NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: time,
          windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1)!
      }
      let press = source.convert(.init(x: source.bounds.midX, y: source.bounds.midY), to: nil)
      source.mouseDown(with: event(.leftMouseDown, press))
      source.mouseDragged(with: event(.leftMouseDragged, .init(x: press.x + 20, y: press.y)))
      source.mouseDragged(with: event(.leftMouseDragged, destination))
      XCTAssertNil(controller.debugDragPlacement?.groupId)
      source.mouseUp(with: event(.leftMouseUp, destination))
      let move = try XCTUnwrap(intents.last { $0["action"] as? String == "reorder-tab" })
      XCTAssertTrue(move["targetGroupId"] is NSNull)
      XCTAssertEqual(move["targetTabId"] as? Int, 6)
      XCTAssertEqual(move["targetPosition"] as? String, "after")
      XCTAssertFalse(window.isVisible)
    }
  }
}
