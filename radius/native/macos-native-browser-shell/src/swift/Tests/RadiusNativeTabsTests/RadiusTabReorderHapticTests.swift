import AppKit
import XCTest
@testable import RadiusNativeTabs

final class RadiusTabReorderHapticTests: XCTestCase {
  private func descendants<T: NSView>(_ type: T.Type, in view: NSView) -> [T] {
    view.subviews.flatMap { (($0 as? T).map { [$0] } ?? []) + descendants(type, in: $0) }
  }

  private func event(_ type: NSEvent.EventType, _ point: CGPoint) -> NSEvent {
    NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: 0,
      windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
  }

  @MainActor
  func testWholeGroupReorderingTicksOnlyWhenTheInsertionChanges() throws {
    for project in [false, true] {
      for collapsed in [false, true] {
        _ = NSApplication.shared
        let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 900, height: 900),
          styleMask: [.borderless], backing: .buffered, defer: false)
        let canvas = try XCTUnwrap(window.contentView)
        let host = NSView(frame: canvas.bounds)
        canvas.addSubview(host)
        let state = RadiusNativeBrowserShellState(shellId: "group-haptic", activeTabId: 1,
          tabs: (1...6).map { .init(tabId: $0, title: "Tab \($0)") },
          tabGroups: (0..<3).map {
            .init(id: "g\($0)", name: "Group \($0)", tabIds: [$0 * 2 + 1, $0 * 2 + 2],
              collapsed: collapsed, projectId: project ? "project-\($0)" : nil)
          })
        var ticks = 0
        let controller = RadiusNativeBrowserShellController(sourceView: host, state: state,
          intentHandler: { _ in })
        controller.performTabReorderHaptic = { ticks += 1 }
        controller.debugSetReducedMotion(true)
        XCTAssertTrue(controller.attach())
        defer { controller.detach() }
        canvas.layoutSubtreeIfNeeded()
        let rows = descendants(RadiusNativeTabRowView.self, in: canvas)
        let source = try XCTUnwrap(rows.first { $0.item.kind == .groupHeader && $0.item.groupId == "g0" })
        let target = try XCTUnwrap(rows.last { $0.item.groupId == "g2" })
        let press = source.convert(CGPoint(x: 60, y: source.bounds.midY), to: nil)
        let destination = target.convert(CGPoint(x: 60, y: target.bounds.height * 0.85), to: nil)

        source.mouseDown(with: event(.leftMouseDown, press))
        XCTAssertEqual(ticks, 0, "Pressing a group stays silent")
        source.mouseDragged(with: event(.leftMouseDragged, CGPoint(x: press.x, y: press.y - 8)))
        XCTAssertEqual(ticks, 0, "Lifting within the original insertion slot stays silent")
        source.mouseDragged(with: event(.leftMouseDragged, destination))
        XCTAssertEqual(ticks, 1, "A group crossing an insertion boundary must tick")
        for _ in 0..<30 { source.mouseDragged(with: event(.leftMouseDragged, destination)) }
        XCTAssertEqual(ticks, 1, "Repeated samples in the same slot stay silent")
        source.mouseDragged(with: event(.leftMouseDragged, press))
        XCTAssertEqual(ticks, 2, "Returning to the original slot ticks once")
        source.mouseUp(with: event(.leftMouseUp, press))
        XCTAssertEqual(ticks, 2, "Release does not repeat the preview tick")
        XCTAssertFalse(window.isVisible)
      }
    }
  }

  @MainActor
  func testTicksOncePerAcceptedReorderWithoutSelectionOrReleaseTicks() throws {
    for (pinned, grouped) in [(false, false), (true, false), (false, true)] {
      _ = NSApplication.shared
      let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
        styleMask: [.borderless], backing: .buffered, defer: false)
      let host = NSView(frame: window.contentView!.bounds)
      window.contentView!.addSubview(host)
      let state = RadiusNativeBrowserShellState(shellId: "reorder-haptic", activeTabId: 1,
        tabs: (1...3).map { .init(tabId: $0, title: "Tab \($0)", pinned: pinned) },
        tabGroups: grouped ? [.init(id: "group", name: "Project", tabIds: [1, 2, 3])] : [])
      var ticks = 0
      var intents: [[String: Any]] = []
      let controller = RadiusNativeBrowserShellController(sourceView: host, state: state,
        intentHandler: { intents.append($0) })
      controller.performTabReorderHaptic = { ticks += 1 }
      controller.debugSetReducedMotion(true)
      XCTAssertTrue(controller.attach())
      defer { controller.detach() }
      window.contentView!.layoutSubtreeIfNeeded()
      let rows = descendants(RadiusNativeTabRowView.self, in: window.contentView!)
      let source = try XCTUnwrap(rows.first { $0.item.tabIds == [1] })
      let target = try XCTUnwrap(rows.first { $0.item.tabIds == [3] })
      let press = source.convert(CGPoint(x: source.bounds.midX, y: source.bounds.midY), to: nil)
      let destination = target.convert(CGPoint(x: pinned ? target.bounds.maxX - 2 : target.bounds.midX,
        y: pinned ? target.bounds.midY : target.bounds.height * 0.85), to: nil)

      source.mouseDown(with: event(.leftMouseDown, press))
      XCTAssertEqual(ticks, 0, "Selecting a tab must not produce a reorder tick")
      source.mouseDragged(with: event(.leftMouseDragged, destination))
      XCTAssertEqual(ticks, 1, "The first accepted reorder must tick, even on a large pointer jump")
      for _ in 0..<30 {
        source.mouseDragged(with: event(.leftMouseDragged, destination))
      }
      XCTAssertEqual(ticks, 1, "Repeated samples in the same insertion slot stay silent")
      source.mouseDragged(with: event(.leftMouseDragged, press))
      XCTAssertEqual(ticks, 2, "Moving back across a boundary produces a new tick")
      // Beyond the window, not merely over content (which is now a distinct
      // pane-insertion destination with its own accepted-placement feedback).
      source.mouseDragged(with: event(.leftMouseDragged,
        CGPoint(x: window.contentView!.bounds.maxX + 60, y: press.y)))
      XCTAssertEqual(ticks, 2, "Tear-out owns its own feedback")
      source.mouseDragged(with: event(.leftMouseDragged, press))
      XCTAssertEqual(ticks, 2, "Docking must not add another reorder tick")
      source.mouseUp(with: event(.leftMouseUp, press))
      XCTAssertEqual(ticks, 2, "Release must not repeat the preview tick")
      XCTAssertFalse(window.isVisible)
    }
  }
}
