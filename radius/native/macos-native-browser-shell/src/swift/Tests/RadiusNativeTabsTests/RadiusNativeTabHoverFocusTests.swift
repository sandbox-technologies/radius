import AppKit
import XCTest
@testable import RadiusNativeTabs

/// Deterministic focus without activating a window on the user's desktop.
@MainActor final class RadiusNativeHoverTestWindow: NSWindow {
  var reportsKey = true
  var simulatedPointer: NSPoint?
  override var isKeyWindow: Bool { reportsKey }
  override var mouseLocationOutsideOfEventStream: NSPoint { simulatedPointer ?? super.mouseLocationOutsideOfEventStream }
}

@MainActor
final class RadiusNativeTabHoverFocusTests: XCTestCase {
  private final class Activity { var active = true }

  private func withShell(_ body: (RadiusNativeBrowserShellController, RadiusNativeHoverTestWindow,
    Activity, RadiusNativeTabHoverCardRequest) throws -> Void) throws {
    _ = NSApplication.shared
    let window = RadiusNativeHoverTestWindow(contentRect: .init(x: -12000, y: -12000, width: 1000, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let activity = Activity(), suite = "HoverFocus.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    let controller = RadiusNativeBrowserShellController(sourceView: try XCTUnwrap(window.contentView),
      state: .init(shellId: suite, activeTabId: 1, sidebarWidth: 260,
        tabs: [.init(tabId: 1, title: "New Chat", active: true)]),
      intentHandler: { _ in }, sidebarPreferenceStore: .init(defaults: defaults),
      applicationIsActive: { activity.active })
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer {
      controller.detach(); window.close(); defaults.removePersistentDomain(forName: suite)
    }
    let request = try JSONDecoder().decode(RadiusNativeTabHoverCardRequest.self, from: Data(
      #"{"anchorRect":{"x":8,"y":120,"width":250,"height":34},"placement":"right","title":"New Chat","url":"radius://chat"}"#.utf8))
    try body(controller, window, activity, request)
    XCTAssertTrue(NSScreen.screens.allSatisfy { !$0.frame.intersects(window.frame) })
  }

  func testLatePreviewCannotOpenInInactiveAppOrBackgroundWindow() throws {
    try withShell { controller, window, activity, request in
      for (appActive, windowKey) in [(false, true), (true, false), (false, false)] {
        activity.active = appActive; window.reportsKey = windowKey
        XCTAssertFalse(controller.showTabHoverCard(promptId: "late", request: request, eventHandler: { _ in }))
        XCTAssertTrue(window.childWindows?.isEmpty ?? true)
        _ = controller.hideTabHoverCard(promptId: "late")
      }
      activity.active = true; window.reportsKey = true
      XCTAssertTrue(controller.showTabHoverCard(promptId: "fresh", request: request, eventHandler: { _ in }))
    }
  }

  func testWindowFocusLossSynchronouslyDismissesLegacyPreviewWithoutBackendCallback() throws {
    try withShell { controller, window, _, request in
      XCTAssertTrue(controller.showTabHoverCard(promptId: "visible", request: request, eventHandler: { _ in }))
      let panel = try XCTUnwrap(window.childWindows?.first)
      window.reportsKey = false
      NotificationCenter.default.post(name: NSWindow.didResignKeyNotification, object: window)
      XCTAssertFalse(panel.isVisible)
      XCTAssertNil(panel.parent)
      XCTAssertFalse(controller.hideTabHoverCard(promptId: "visible"), "Focus loss must dispose the session itself")
    }
  }

  func testApplicationFocusLossInvalidatesPendingWorkAndRejectsLateUpdates() throws {
    try withShell { controller, window, activity, request in
      var invalidations = 0
      controller.onNativeHoverInvalidated = { invalidations += 1 }
      XCTAssertTrue(controller.showTabHoverCard(promptId: "visible", request: request, eventHandler: { _ in }))
      let panel = try XCTUnwrap(window.childWindows?.first)
      let before = invalidations
      activity.active = false
      // App deactivation can arrive before a matching window notification.
      NotificationCenter.default.post(name: NSApplication.didResignActiveNotification, object: NSApplication.shared)
      XCTAssertGreaterThan(invalidations, before)
      XCTAssertFalse(panel.isVisible); XCTAssertNil(panel.parent)
      let update = try JSONDecoder().decode(RadiusNativeTabHoverCardUpdate.self, from: Data(#"{"title":"Late image"}"#.utf8))
      XCTAssertFalse(controller.updateTabHoverCard(promptId: "visible", update: update))
      XCTAssertFalse(controller.showTabHoverCard(promptId: "visible", request: request, eventHandler: { _ in }))
      activity.active = true
      XCTAssertTrue(window.childWindows?.isEmpty ?? true, "Reactivation must not revive a stale preview")
      XCTAssertTrue(controller.showTabHoverCard(promptId: "fresh", request: request, eventHandler: { _ in }))
      let fresh = try XCTUnwrap(window.childWindows?.first as? NSPanel)
      XCTAssertTrue(fresh.hidesOnDeactivate)
    }
  }
}
