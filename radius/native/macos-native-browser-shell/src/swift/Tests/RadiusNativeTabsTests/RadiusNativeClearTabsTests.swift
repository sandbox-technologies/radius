import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeClearTabsTests: XCTestCase {
  func testRecentShowsClearWithoutHoverAndSendsScopedIntent() throws {
    for dark in [false, true] {
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 700, height: 500),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let canvas = try XCTUnwrap(window.contentView)
      let source = NSView(frame: canvas.bounds); canvas.addSubview(source)
      let suite = "RadiusClearPaddingTests.\(UUID().uuidString)"
      let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
      defer { defaults.removePersistentDomain(forName: suite) }
      let state = RadiusNativeBrowserShellState(shellId: "clear-padding", dark: dark,
        activeTabId: 1, tabs: [.init(tabId: 1, title: "Owned fixture", active: true)])
      var intents: [[String: Any]] = []
      let controller = RadiusNativeBrowserShellController(sourceView: source, state: state, intentHandler: { intents.append($0) },
        sidebarPreferenceStore: .init(defaults: defaults))
      controller.debugSetReducedMotion(true)
      XCTAssertTrue(controller.attach()); defer { controller.detach() }
      canvas.layoutSubtreeIfNeeded()
      func descendants(_ v: NSView) -> [NSView] { v.subviews.flatMap { [$0] + descendants($0) } }
      XCTAssertFalse(descendants(canvas).contains { $0.accessibilityIdentifier() == "radius.native-shell.clear-tabs" })
      let button = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.native-shell.clear-recent-tabs"
      } as? NSButton)
      XCTAssertFalse(button.isHiddenOrHasHiddenAncestor)
      XCTAssertTrue(button.isEnabled)
      XCTAssertEqual(button.title, "Clear")
      XCTAssertGreaterThan(button.frame.width, 0)
      button.performClick(nil)
      XCTAssertEqual(intents.last?["action"] as? String, "clear-recent-tabs")
      XCTAssertFalse(button.isEnabled)
    }
  }
}
