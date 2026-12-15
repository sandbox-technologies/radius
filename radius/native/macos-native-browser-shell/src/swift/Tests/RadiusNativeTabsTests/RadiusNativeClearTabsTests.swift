import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeClearTabsTests: XCTestCase {
  func testSidebarShowsTabsWithoutAClearButton() throws {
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
      let controller = RadiusNativeBrowserShellController(sourceView: source, state: state, intentHandler: { _ in },
        sidebarPreferenceStore: .init(defaults: defaults))
      controller.debugSetReducedMotion(true)
      XCTAssertTrue(controller.attach()); defer { controller.detach() }
      canvas.layoutSubtreeIfNeeded()
      func descendants(_ v: NSView) -> [NSView] { v.subviews.flatMap { [$0] + descendants($0) } }
      XCTAssertFalse(descendants(canvas).contains { $0.accessibilityIdentifier() == "radius.native-shell.clear-tabs" })
      XCTAssertTrue(descendants(canvas).contains { $0 is RadiusNativeTabRowView })
    }
  }
}
