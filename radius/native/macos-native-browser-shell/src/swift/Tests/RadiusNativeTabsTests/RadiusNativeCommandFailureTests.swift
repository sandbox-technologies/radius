import AppKit
import XCTest
@testable import RadiusNativeTabs

final class RadiusNativeCommandFailureTests: XCTestCase {
  @MainActor
  func testRejectedMoveAndRetryNeverCreateFailureChrome() throws {
    _ = NSApplication.shared
    // Hidden test window: no activation, ordering or global input.
    let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    let source = NSView(frame: window.contentView!.bounds)
    window.contentView!.addSubview(source)
    var intents: [[String: Any]] = []
    var state = RadiusNativeBrowserShellState(revision: 7, shellId: "move-feedback", activeTabId: 1,
      tabs: [RadiusNativeTab(tabId: 1, title: "One", active: true),
             RadiusNativeTab(tabId: 2, title: "Two"), RadiusNativeTab(tabId: 3, title: "Three")])
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { intents.append($0) })
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    window.contentView!.layoutSubtreeIfNeeded()
    func assertNoFeedback(file: StaticString = #filePath, line: UInt = #line) {
      let views = descendants(window.contentView!)
      XCTAssertFalse(views.contains { $0.identifier?.rawValue.contains("command-status") == true }, file: file, line: line)
      XCTAssertFalse(views.contains { ($0 as? NSTextField)?.stringValue.contains("INTERNAL") == true }, file: file, line: line)
    }
    let newTab = try XCTUnwrap(descendants(window.contentView!).first {
      $0.accessibilityIdentifier() == "radius.native-shell.new-tab"
    })
    let initialHeaderFrame = newTab.frame
    func drag() throws -> String {
      intents.removeAll()
      XCTAssertTrue(controller.debugPerformTabDrag(sourceTabId: 1, targetTabId: 3,
        targetPosition: "sidebar-reorder", durationMilliseconds: 0, sampleCount: 8))
      let deadline = Date().addingTimeInterval(2)
      while !intents.contains(where: { $0["action"] as? String == "reorder-tab" }) && Date() < deadline {
        RunLoop.main.run(until: Date().addingTimeInterval(0.01))
      }
      return try XCTUnwrap(intents.last(where: { $0["action"] as? String == "reorder-tab" })?["commandId"] as? String)
    }
    func ack(_ id: String, _ status: RadiusNativeCommandStatus, _ message: String?) {
      XCTAssertTrue(controller.acknowledge(commandResult: RadiusNativeShellCommandResult(
        shellId: state.shellId, commandId: id, sourceRevision: state.revision,
        sourceNativeRevision: state.nativeRevision, sourceNativeLayoutRevision: state.nativeLayoutRevision,
        status: status, acceptedRevision: nil, acceptedLayoutRevision: nil, message: message)))
    }
    let rejected = try drag()
    ack(rejected, .rejected, "The tab move was not committed. INTERNAL diagnostic")
    XCTAssertFalse(controller.debugHasPendingTabProjection)
    XCTAssertEqual(controller.debugCommandFailureMessage, "The tab move was not committed. INTERNAL diagnostic")
    XCTAssertEqual(controller.state.tabs.map(\.tabId), [1, 2, 3])
    XCTAssertEqual(controller.state.activeTabId, 1)
    XCTAssertEqual(newTab.frame, initialHeaderFrame, "Failures must not reserve blank banner space")
    assertNoFeedback()
    let retry = try drag()
    // Only an authoritative update moves rows; acceptance alone cannot invent order.
    state = RadiusNativeBrowserShellState(revision: 8, shellId: state.shellId, activeTabId: 1,
      tabs: [state.tabs[1], state.tabs[2], state.tabs[0]])
    controller.update(state: state, animated: false)
    ack(retry, .accepted, nil)
    XCTAssertFalse(controller.debugHasPendingTabProjection)
    XCTAssertNil(controller.debugCommandFailureMessage)
    assertNoFeedback()
    state = RadiusNativeBrowserShellState(revision: 9, shellId: state.shellId, activeTabId: 1,
      tabs: [state.tabs[2], state.tabs[0], state.tabs[1]])
    controller.update(state: state, animated: false)
    let failed = try drag()
    ack(failed, .failed, "/private/internal/path: revision mismatch")
    XCTAssertNotNil(controller.debugCommandFailureMessage)
    assertNoFeedback()
    state = RadiusNativeBrowserShellState(revision: 10, shellId: state.shellId,
      spaceCreation: .init(profileId: "work", profiles: [.init(id: "work", name: "Default")]),
      activeTabId: 1, tabs: state.tabs)
    controller.update(state: state, animated: false)
    ack(try drag(), .rejected, "Another rejected move")
    assertNoFeedback()
    controller.debugSetReducedMotion(false)
    let addSpace = try XCTUnwrap(descendants(window.contentView!).compactMap { $0 as? NSButton }.first {
      $0.accessibilityIdentifier() == "radius.native-shell.add-space"
    })
    XCTAssertTrue(addSpace.isEnabled)
    addSpace.sendAction(addSpace.action!, to: addSpace.target)
    // Do not drain the run loop or force a layout: catch the first entry frame,
    // while the creation slide is running and before its completion callback.
    assertNoFeedback()
    RunLoop.main.run(until: Date().addingTimeInterval(0.5))
    assertNoFeedback()
    XCTAssertNotNil(controller.debugCommandFailureMessage, "Presentation suppression must not falsify the rejection")
  }

  @MainActor
  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }
}
