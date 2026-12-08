import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSpaceSidebarPresentationTests: XCTestCase {
  private final class Time { var value = 0.0 }
  @MainActor private final class Fixture {
    let window: NSWindow
    let controller: RadiusNativeBrowserShellController
    let defaults: UserDefaults
    let suite = "SpaceSidebar.\(UUID().uuidString)"
    var state: RadiusNativeBrowserShellState
    var geometry: RadiusNativeBrowserGeometry?
    var intents: [[String: Any]] = []
    let ownsWindow: Bool
    let time = Time()
    let clock: RadiusRowAnimationClock

    init(id: Int, collapsed: Bool = true, width: Double = 290, window: NSWindow? = nil,
      pinned: Bool = false, project: Bool = false) throws {
      _ = NSApplication.shared
      ownsWindow = window == nil
      self.window = window ?? NSWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 720),
        styleMask: [.borderless], backing: .buffered, defer: false)
      self.window.isReleasedWhenClosed = false
      defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
      let time = self.time
      clock = RadiusRowAnimationClock(now: { time.value }, automaticallyDriven: false)
      state = .init(revision: 1, nativeRevision: 1, nativeLayoutRevision: 1,
        shellId: "space-sidebar-\(id)",
        spaceCreation: .init(profileId: "profile-\(id)", profiles: [.init(id: "profile-\(id)", name: "Test")]),
        sidebarCollapsed: collapsed, activeTabId: id,
        sidebarWidth: width, singlePaneLayout: .init(layoutRevision: 1, enabled: true, targetWebContentsId: id),
        tabs: [.init(tabId: id, title: "Space \(id)", url: "https://example.test", active: true, pinned: pinned)],
        tabGroups: project ? [.init(id: "project", name: "Project", tabIds: [id], pinned: true,
          kind: "project", projectId: "project")] : [])
      var recordGeometry: ((RadiusNativeBrowserGeometry) -> Void)?
      var recordIntent: (([String: Any]) -> Void)?
      controller = RadiusNativeBrowserShellController(sourceView: try XCTUnwrap(self.window.contentView),
        state: state, intentDelivery: .legacyJSON { recordIntent?($0) },
        geometryHandler: { recordGeometry?($0) }, sidebarPreferenceStore: .init(defaults: defaults),
        motionCoordinator: RadiusTabMotionCoordinator(rowClock: clock))
      recordGeometry = { [weak self] in self?.geometry = $0 }
      recordIntent = { [weak self] in self?.intents.append($0) }
      controller.debugSetReducedMotion(true)
      XCTAssertTrue(controller.attach())
      self.window.contentView?.layoutSubtreeIfNeeded()
      intents = []
    }

    func close() {
      controller.detach()
      XCTAssertFalse(window.isVisible, "No test window may appear on the user's desktop")
      if ownsWindow { window.close() }
      defaults.removePersistentDomain(forName: suite)
    }
  }

  func testCreationPagerKeepsRowsAtTheSameHeightAfterLegacySpaceHandoff() throws {
    func find<T: NSView>(_ type: T.Type, in view: NSView) -> T? {
      if let match = view as? T { return match }
      return view.subviews.lazy.compactMap { find(type, in: $0) }.first
    }
    for pinned in [false, true] {
      let a = try Fixture(id: 1, collapsed: false, pinned: pinned)
      let b = try Fixture(id: 2, collapsed: false, pinned: pinned)
      defer { b.close(); a.close() }
      let originalA = try XCTUnwrap(a.controller.debugRowFrameInRoot(for: "slot:tab:1"))
      let originalB = try XCTUnwrap(b.controller.debugRowFrameInRoot(for: "slot:tab:2"))
      for f in [a, b] {
        let content = try XCTUnwrap(f.window.contentView)
        let plus = try XCTUnwrap(find(RadiusNativeAddSpaceButton.self, in: content))
        plus.sendAction(plus.action!, to: plus.target)
        let form = try XCTUnwrap(find(RadiusNativeSpaceCreationView.self, in: content))
        XCTAssertFalse(form.isHidden)
        // A same-window draft mounts the persistent page host. The subsequent
        // cross-window handoff must return that page to its host coordinates.
        form.cancelButton.performClick(nil)
        RadiusNativeSpacePageHost.forWindow(f.window).settle()
      }
      XCTAssertEqual(a.controller.debugRowFrameInRoot(for: "slot:tab:1"), originalA)
      XCTAssertEqual(b.controller.debugRowFrameInRoot(for: "slot:tab:2"), originalB)
      for _ in 0..<3 {
        a.controller.debugSetReducedMotion(false)
        b.controller.debugSetReducedMotion(false)
        XCTAssertTrue(b.controller.transitionSpace(from: a.controller, direction: 1))
        // Force the same synchronous lease cleanup used by interruption,
        // resize and Reduced Motion, without showing either test window.
        b.controller.debugSetReducedMotion(true)
        XCTAssertEqual(a.controller.debugRowFrameInRoot(for: "slot:tab:1"), originalA,
          "The outgoing page must not count the 88-point header twice")
        XCTAssertEqual(b.controller.debugRowFrameInRoot(for: "slot:tab:2"), originalB,
          "The incoming page must return to its existing host offset")
        a.controller.update(state: a.state, animated: false)
        b.controller.update(state: b.state, animated: false)
        XCTAssertEqual(a.controller.debugRowFrameInRoot(for: "slot:tab:1"), originalA)
        XCTAssertEqual(b.controller.debugRowFrameInRoot(for: "slot:tab:2"), originalB)
      }
      XCTAssertTrue(a.intents.isEmpty && b.intents.isEmpty, "Layout never changes tab or Space membership")
    }
  }

  func testActiveCreationDraftHandoffPreservesPinnedProjectAndFloatingSidebarGeometry() throws {
    func find<T: NSView>(_ type: T.Type, in view: NSView) -> T? {
      if let match = view as? T { return match }
      return view.subviews.lazy.compactMap { find(type, in: $0) }.first
    }
    for collapsed in [false, true] {
      let a = try Fixture(id: 1, collapsed: collapsed, project: true)
      let b = try Fixture(id: 2, collapsed: collapsed)
      defer { b.close(); a.close() }
      if collapsed {
        XCTAssertTrue(a.controller.revealCollapsedSidebarOverlay())
        XCTAssertTrue(b.controller.revealCollapsedSidebarOverlay())
      }
      let projectFrame = try XCTUnwrap(a.controller.debugRowFrameInRoot(for: "group:project"))
      let tabFrame = try XCTUnwrap(a.controller.debugRowFrameInRoot(for: "slot:tab:1"))
      let destinationFrame = try XCTUnwrap(b.controller.debugRowFrameInRoot(for: "slot:tab:2"))
      let content = try XCTUnwrap(a.window.contentView)
      let plus = try XCTUnwrap(find(RadiusNativeAddSpaceButton.self, in: content))
      plus.sendAction(plus.action!, to: plus.target)
      let form = try XCTUnwrap(find(RadiusNativeSpaceCreationView.self, in: content))
      form.nameField.stringValue = "New Space"
      form.controlTextDidChange(.init(name: NSControl.textDidChangeNotification))
      form.createButton.performClick(nil)
      XCTAssertTrue(form.pending)
      let submitted = try XCTUnwrap(a.intents.last)
      let draftId = form.draftId
      a.controller.debugSetReducedMotion(false)
      b.controller.debugSetReducedMotion(false)
      XCTAssertTrue(b.controller.transitionSpace(from: a.controller, direction: 1))
      b.controller.debugSetReducedMotion(true)
      XCTAssertTrue(form.isHidden)
      XCTAssertEqual(a.controller.debugRowFrameInRoot(for: "group:project"), projectFrame)
      XCTAssertEqual(a.controller.debugRowFrameInRoot(for: "slot:tab:1"), tabFrame)
      XCTAssertEqual(b.controller.debugRowFrameInRoot(for: "slot:tab:2"), destinationFrame,
        "The new destination without a retained pager must still use sidebar coordinates")
      XCTAssertEqual(a.intents.map { $0["action"] as? String }, ["create-space", "cancel-space-creation"])
      XCTAssertEqual(a.intents.last?["draftId"] as? String, draftId)
      XCTAssertFalse(form.pending)
      // A late reply from the abandoned draft cannot create another handoff
      // or overwrite the destination after its cancellation.
      for status in ["accepted", "failed"] {
        let reply: [String: Any] = ["protocolVersion": submitted["protocolVersion"]!, "shellId": a.state.shellId,
          "commandId": submitted["commandId"]!, "sourceRevision": submitted["sourceRevision"]!,
          "sourceNativeRevision": submitted["sourceNativeRevision"]!,
          "sourceNativeLayoutRevision": submitted["sourceNativeLayoutRevision"]!, "status": status]
        XCTAssertFalse(a.controller.acknowledge(commandResult: try JSONDecoder().decode(RadiusNativeShellCommandResult.self,
          from: JSONSerialization.data(withJSONObject: reply))))
        XCTAssertTrue(form.isHidden)
        XCTAssertEqual(b.controller.debugRowFrameInRoot(for: "slot:tab:2"), destinationFrame)
      }
      XCTAssertEqual(a.intents.count, 2, "Late acknowledgements must not emit another cancellation")
      XCTAssertTrue(b.intents.isEmpty)
    }
  }

  func testLegacyHandoffKeepsInsetSidebarOpenEvenWithReducedMotion() throws {
    let a = try Fixture(id: 1), b = try Fixture(id: 2)
    defer { b.close(); a.close() }
    let viewport = b.geometry?.viewportRect
    XCTAssertTrue(a.controller.revealCollapsedSidebarOverlay())
    let frame = a.controller.debugSidebarFrameInRoot
    XCTAssertFalse(b.controller.transitionSpace(from: a.controller, direction: 1), "Reduced Motion skips paging, not presentation transfer")
    XCTAssertTrue(b.controller.debugCollapsedSidebarOverlayVisible)
    XCTAssertTrue(b.controller.debugFloatingSidebarVisible)
    XCTAssertTrue(b.controller.debugSidebarCollapsed)
    XCTAssertEqual(b.controller.debugSidebarFrameInRoot, frame)
    XCTAssertEqual(b.controller.debugSidebarOpacity, 1)
    XCTAssertEqual(b.geometry?.viewportRect, viewport, "Floating reveal must not reserve page width")
    XCTAssertTrue(b.intents.isEmpty, "Transient reveal is not a tab or pin command")
    b.controller.update(state: b.state, animated: false)
    XCTAssertEqual(b.controller.debugSidebarFrameInRoot, frame, "A renderer refresh must not collapse the inherited overlay")
    XCTAssertTrue(b.controller.debugFloatingSidebarVisible)
  }

  func testRetainedSameWindowHandoffTransfersOverlayBeforeOutgoingCleanup() throws {
    let a = try Fixture(id: 1), b = try Fixture(id: 2, window: a.window)
    defer { b.close(); a.close() }
    XCTAssertTrue(a.controller.setSpacePresented(true))
    XCTAssertTrue(b.controller.setSpacePresented(false))
    XCTAssertTrue(a.controller.revealCollapsedSidebarOverlay())
    let frame = a.controller.debugSidebarFrameInRoot, viewport = b.geometry?.viewportRect
    for _ in 0..<3 {
      XCTAssertTrue(b.controller.presentSpace(from: a.controller, direction: 1))
      XCTAssertEqual(b.controller.debugSidebarFrameInRoot, frame)
      XCTAssertTrue(b.controller.debugFloatingSidebarVisible)
      XCTAssertEqual(b.geometry?.viewportRect, viewport)
      XCTAssertTrue(a.controller.presentSpace(from: b.controller, direction: -1))
      XCTAssertTrue(a.controller.debugFloatingSidebarVisible)
      XCTAssertEqual(a.controller.debugSidebarFrameInRoot, frame)
    }
    XCTAssertTrue(a.intents.isEmpty && b.intents.isEmpty)
  }

  func testStaleDestinationPinAndWidthDoNotChangeThePulledOutFrame() throws {
    let a = try Fixture(id: 1, width: 330), b = try Fixture(id: 2, collapsed: false, width: 220)
    defer { b.close(); a.close() }
    XCTAssertTrue(a.controller.revealCollapsedSidebarOverlay())
    _ = b.controller.transitionSpace(from: a.controller, direction: 1)
    XCTAssertTrue(b.controller.debugSidebarCollapsed)
    XCTAssertTrue(b.controller.debugFloatingSidebarVisible)
    XCTAssertEqual(b.controller.debugSidebarFrameInRoot, a.controller.debugSidebarFrameInRoot)
    XCTAssertNil(b.geometry?.sidebarFrame)
    XCTAssertEqual(b.intents.filter { $0["action"] as? String == "set-sidebar-collapsed" }.count, 1)
    XCTAssertFalse(b.defaults.bool(forKey: "radius.native-sidebar.presentation.collapsed"),
      "Switching presentation must not persist or overwrite another profile's preferences")
  }

  func testHiddenSpaceResizeKeepsDestinationsPreparedBeforePresentation() throws {
    let a = try Fixture(id: 1, collapsed: false)
    let b = try Fixture(id: 2, collapsed: false, window: a.window)
    let c = try Fixture(id: 3, collapsed: false, window: a.window)
    defer { c.close(); b.close(); a.close() }
    XCTAssertTrue(a.controller.setSpacePresented(true))
    XCTAssertTrue(b.controller.setSpacePresented(false))
    XCTAssertTrue(c.controller.setSpacePresented(false))
    var active = a
    for (index, next) in [b, c, a, b].enumerated() {
      let hidden: [Fixture] = [a, b, c].filter { $0 !== active }
      let before = hidden.map { $0.geometry?.sequence }
      a.window.setContentSize(.init(width: 1100 + index * 40, height: 760 + index * 30))
      a.window.contentView?.layoutSubtreeIfNeeded()
      for (offset, fixture) in hidden.enumerated() {
        XCTAssertGreaterThan(try XCTUnwrap(fixture.geometry?.sequence), try XCTUnwrap(before[offset]),
          "Deferring hidden geometry makes a Space switch wait for its first correctly sized renderer frame")
        XCTAssertEqual(fixture.geometry?.viewportRect, active.geometry?.viewportRect,
          "Hidden destinations must have current viewport bounds before the next Space switch")
      }
      let visibleGeometry = try XCTUnwrap(active.geometry)
      XCTAssertTrue(next.controller.presentSpace(from: active.controller, direction: 1))
      XCTAssertEqual(next.geometry?.viewportRect, visibleGeometry.viewportRect,
        "The destination must lay out at current bounds before being shown")
      XCTAssertEqual(next.controller.debugSidebarFrameInRoot, active.controller.debugSidebarFrameInRoot)
      active = next
    }
    XCTAssertTrue(a.intents.isEmpty && b.intents.isEmpty && c.intents.isEmpty,
      "Preparing hidden presentation must not mutate native tab state")
  }

  func testHiddenSourceDoesNotResurrectAnOldDestinationOverlayAndEscapeStillDismisses() throws {
    let a = try Fixture(id: 1), b = try Fixture(id: 2)
    defer { b.close(); a.close() }
    XCTAssertTrue(a.controller.revealCollapsedSidebarOverlay())
    _ = b.controller.transitionSpace(from: a.controller, direction: 1)
    let escape = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
      timestamp: 1, windowNumber: b.window.windowNumber, context: nil,
      characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
    XCTAssertNil(b.controller.handleSidebarOverlayEvent(escape))
    XCTAssertFalse(b.controller.debugFloatingSidebarVisible)
    _ = a.controller.transitionSpace(from: b.controller, direction: -1)
    XCTAssertFalse(a.controller.debugFloatingSidebarVisible)
    XCTAssertTrue(a.controller.debugSidebarCollapsed)
    XCTAssertTrue(a.controller.revealCollapsedSidebarOverlay())
    NotificationCenter.default.post(name: NSWindow.didResignKeyNotification, object: a.window)
    XCTAssertFalse(a.controller.debugFloatingSidebarVisible, "Real app focus loss still dismisses a settled overlay")
  }

  func testSourceFocusLossDoesNotCollapseAnOutgoingPageBorrowedByTheNewWindow() throws {
    let a = try Fixture(id: 1), b = try Fixture(id: 2)
    defer { b.close(); a.close() }
    XCTAssertTrue(a.controller.revealCollapsedSidebarOverlay())
    a.controller.debugSetReducedMotion(false); b.controller.debugSetReducedMotion(false)
    XCTAssertTrue(b.controller.transitionSpace(from: a.controller, direction: 1))
    let frame = a.controller.debugSidebarFrameInRoot
    NotificationCenter.default.post(name: NSWindow.didResignKeyNotification, object: a.window)
    XCTAssertTrue(a.controller.debugCollapsedSidebarOverlayVisible)
    XCTAssertEqual(a.controller.debugSidebarFrameInRoot, frame)
    XCTAssertTrue(b.controller.debugFloatingSidebarVisible)
    b.controller.debugSetReducedMotion(true)
    XCTAssertTrue(b.controller.debugFloatingSidebarVisible)
  }

  func testDestinationOldHideAnimationCannotResumeAfterHandoff() throws {
    let a = try Fixture(id: 1), b = try Fixture(id: 2)
    defer { b.close(); a.close() }
    XCTAssertTrue(a.controller.revealCollapsedSidebarOverlay())
    XCTAssertTrue(b.controller.revealCollapsedSidebarOverlay())
    a.controller.debugSetReducedMotion(false); b.controller.debugSetReducedMotion(false)
    XCTAssertTrue(b.controller.hideCollapsedSidebarOverlay())
    b.time.value += 0.02; b.clock.advance()
    XCTAssertEqual(b.controller.debugSidebarOpacity, 1)
    XCTAssertLessThan(b.controller.debugSidebarFrameInRoot.minX, 0)
    XCTAssertTrue(b.controller.transitionSpace(from: a.controller, direction: 1))
    let frame = a.controller.debugSidebarFrameInRoot
    b.time.value += 0.1; b.clock.advance()
    XCTAssertEqual(b.controller.debugSidebarFrameInRoot, frame)
    XCTAssertEqual(b.controller.debugSidebarOpacity, 1)
    NotificationCenter.default.post(name: NSWindow.didResignKeyNotification, object: b.window)
    XCTAssertFalse(b.controller.debugFloatingSidebarVisible,
      "Real focus loss of the destination still dismisses during a page transition")
  }

  func testDestinationPendingPointerExitIsCancelledByHandoff() throws {
    let a = try Fixture(id: 1), b = try Fixture(id: 2)
    defer { b.close(); a.close() }
    XCTAssertTrue(a.controller.revealCollapsedSidebarOverlay())
    XCTAssertTrue(b.controller.revealCollapsedSidebarOverlay())
    let outside = try XCTUnwrap(NSEvent.mouseEvent(with: .mouseMoved,
      location: .init(x: 800, y: 300), modifierFlags: [], timestamp: 1,
      windowNumber: b.window.windowNumber, context: nil, eventNumber: 1, clickCount: 0, pressure: 0))
    _ = b.controller.handleSidebarOverlayEvent(outside)
    _ = b.controller.transitionSpace(from: a.controller, direction: 1)
    RunLoop.main.run(until: Date().addingTimeInterval(0.18))
    XCTAssertTrue(b.controller.debugFloatingSidebarVisible)
    XCTAssertEqual(b.controller.debugSidebarFrameInRoot, a.controller.debugSidebarFrameInRoot)
  }
}
