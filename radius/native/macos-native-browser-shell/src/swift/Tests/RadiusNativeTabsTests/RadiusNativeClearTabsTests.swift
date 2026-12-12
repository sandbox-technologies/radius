import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeClearTabsTests: XCTestCase {
  func testTabsRootOmitsClearActionAcrossWidthsAndThemes() throws {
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
      for width in [180.0, 290, 360] {
        controller.update(state: .init(shellId: state.shellId, dark: dark, activeTabId: 1,
          sidebarWidth: width, tabs: state.tabs), animated: false)
        for inset in [false, true] {
          if inset {
            XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
            XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
          }
          canvas.layoutSubtreeIfNeeded()
          let views = descendants(canvas)
          XCTAssertFalse(views.contains { $0.accessibilityIdentifier() == "radius.native-shell.clear-tabs" })
          let roots = views.filter { $0.accessibilityIdentifier() == "radius.native-shell.projects-toggle" }
          XCTAssertEqual(roots.count, 1)
          XCTAssertEqual(roots.first?.accessibilityLabel(), "Tabs")
          if inset { XCTAssertTrue(controller.requestSidebarToggleFromShortcut()) }
        }
      }
      XCTAssertFalse(window.isVisible)
    }
  }

  func testReplacingClearableTabsWithPinnedTabsNeverMountsClearOrSendsACommand() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 700, height: 500),
      styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let canvas = try XCTUnwrap(window.contentView)
    let source = NSView(frame: canvas.bounds)
    canvas.addSubview(source)
    let suite = "RadiusClearTabsTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let state = RadiusNativeBrowserShellState(
      revision: 7, nativeRevision: 5, nativeLayoutRevision: 3, shellId: "clear-test",
      activeTabId: 1, tabs: [.init(tabId: 1, title: "Disposable page", active: true)])
    var intents: [[String: Any]] = []
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { intents.append($0) }, sidebarPreferenceStore: .init(defaults: defaults))
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    canvas.layoutSubtreeIfNeeded()
    func descendants(_ v: NSView) -> [NSView] { v.subviews.flatMap { [$0] + descendants($0) } }
    XCTAssertEqual(RadiusSidebarSceneBuilder.clearableTabIds(in: state), [1])
    XCTAssertFalse(descendants(canvas).contains { $0.accessibilityIdentifier() == "radius.native-shell.clear-tabs" })
    controller.update(state: .init(revision: 8, nativeRevision: 6, nativeLayoutRevision: 4,
      shellId: state.shellId, activeTabId: 2,
      tabs: [.init(tabId: 2, title: "Pinned survivor", active: true, pinned: true)]), animated: false)
    XCTAssertTrue(RadiusSidebarSceneBuilder.clearableTabIds(in: controller.state).isEmpty)
    XCTAssertFalse(descendants(canvas).contains { $0.accessibilityIdentifier() == "radius.native-shell.clear-tabs" })
    XCTAssertFalse(intents.contains { $0["action"] as? String == "clear-tabs" })
    XCTAssertFalse(window.isVisible)
  }
}
