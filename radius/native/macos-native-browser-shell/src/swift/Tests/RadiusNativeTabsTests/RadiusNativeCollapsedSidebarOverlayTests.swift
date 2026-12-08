import AppKit
import XCTest
@testable import RadiusNativeTabs

final class RadiusNativeCollapsedSidebarOverlayTests: XCTestCase {
  private func makePreferenceStore() throws -> (
    store: RadiusNativeSidebarPreferenceStore,
    cleanup: () -> Void
  ) {
    let suiteName = "RadiusNativeCollapsedSidebarOverlayTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defaults.removePersistentDomain(forName: suiteName)
    return (
      RadiusNativeSidebarPreferenceStore(defaults: defaults),
      { defaults.removePersistentDomain(forName: suiteName) }
    )
  }

  @MainActor
  func testOverlayUsesNativeSidebarWithoutChangingCollapsedBrowserGeometry() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 80, y: 120, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    let suiteName = "RadiusNativeCollapsedSidebarOverlayTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }
    var geometries: [RadiusNativeBrowserGeometry] = []
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: RadiusNativeBrowserShellState(
        shellId: "collapsed-sidebar-overlay",
        sidebarCollapsed: true,
        activeTabId: 1,
        singlePaneLayout: RadiusNativeSinglePaneLayout(
          layoutRevision: 7,
          enabled: true,
          targetWebContentsId: 91
        ),
        tabs: [
          RadiusNativeTab(tabId: 1, title: "One", active: true),
          RadiusNativeTab(tabId: 2, title: "Two"),
        ]
      ),
      intentHandler: { _ in },
      geometryHandler: { geometries.append($0) },
      sidebarPreferenceStore: RadiusNativeSidebarPreferenceStore(defaults: defaults)
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    window.contentView?.layoutSubtreeIfNeeded()

    let collapsedGeometry = try XCTUnwrap(geometries.last)
    XCTAssertNil(collapsedGeometry.sidebarFrame)
    XCTAssertEqual(try XCTUnwrap(collapsedGeometry.viewportRect).x, 6, accuracy: 0.001)
    XCTAssertLessThan(controller.debugSidebarFrameInRoot.minX, 0)
    XCTAssertEqual(controller.debugSidebarOpacity, 0, accuracy: 0.001)

    XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
    XCTAssertTrue(controller.debugCollapsedSidebarOverlayVisible)
    XCTAssertEqual(controller.debugSidebarFrameInRoot.minX, 6, accuracy: 0.001)
    XCTAssertEqual(controller.debugSidebarOpacity, 1, accuracy: 0.001)
    let revealedGeometry = try XCTUnwrap(geometries.last)
    XCTAssertNil(revealedGeometry.sidebarFrame)
    XCTAssertEqual(revealedGeometry.viewportRect, collapsedGeometry.viewportRect)

    XCTAssertTrue(controller.hideCollapsedSidebarOverlay())
    XCTAssertFalse(controller.debugCollapsedSidebarOverlayVisible)
    XCTAssertLessThan(controller.debugSidebarFrameInRoot.minX, 0)
    XCTAssertEqual(controller.debugSidebarOpacity, 0, accuracy: 0.001)
    controller.detach()
  }

  @MainActor
  func testTabSearchIgnoresLegacyRevealPermissionButRejectsFullscreenAndDetachedWindows() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 80, y: 120, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    let preferences = try makePreferenceStore()
    defer { preferences.cleanup() }
    var intents: [[String: Any]] = []
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: RadiusNativeBrowserShellState(
        shellId: "collapsed-sidebar-overlay-guard",
        sidebarCollapsed: true,
        activeTabId: 1,
        tabs: [RadiusNativeTab(tabId: 1, title: "One", active: true)]
      ),
      intentHandler: { intents.append($0) },
      sidebarPreferenceStore: preferences.store
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    let hiddenFrame = controller.debugSidebarFrameInRoot
    for legacyPermission in [false, true] {
      let count = intents.count
      XCTAssertTrue(controller.openTabSearchFromShortcut(allowCollapsedSidebarReveal: legacyPermission))
      XCTAssertEqual(intents.count, count + 1)
      XCTAssertEqual(intents.last?["action"] as? String, "open-tab-search")
      XCTAssertFalse(controller.debugCollapsedSidebarOverlayVisible)
      XCTAssertTrue(controller.debugSidebarCollapsed)
      XCTAssertEqual(controller.debugSidebarFrameInRoot, hiddenFrame)
      XCTAssertEqual(controller.debugSidebarOpacity, 0)
    }

    controller.update(
      state: RadiusNativeBrowserShellState(
        shellId: "collapsed-sidebar-overlay-guard",
        sidebarCollapsed: true,
        activeTabId: 1,
        contentFullscreen: true,
        tabs: [RadiusNativeTab(tabId: 1, title: "One", active: true)]
      ),
      animated: false
    )
    let count = intents.count
    for legacyPermission in [false, true] {
      XCTAssertFalse(controller.openTabSearchFromShortcut(allowCollapsedSidebarReveal: legacyPermission))
    }
    XCTAssertFalse(controller.revealCollapsedSidebarOverlay())
    XCTAssertEqual(intents.count, count)
    controller.detach()
    XCTAssertFalse(controller.openTabSearchFromShortcut(allowCollapsedSidebarReveal: true))
    XCTAssertFalse(controller.revealCollapsedSidebarOverlay())
    XCTAssertEqual(intents.count, count)
  }

  @MainActor
  func testShortcutOpensTabSearchWithoutOverlayingAnExpandedSidebar() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 80, y: 120, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    let preferences = try makePreferenceStore()
    defer { preferences.cleanup() }
    var actions: [String] = []
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: RadiusNativeBrowserShellState(
        shellId: "expanded-sidebar-tab-search-shortcut",
        sidebarCollapsed: false,
        activeTabId: 1,
        tabs: [RadiusNativeTab(tabId: 1, title: "One", active: true)]
      ),
      intentHandler: { payload in
        if let action = payload["action"] as? String { actions.append(action) }
      },
      sidebarPreferenceStore: preferences.store
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())

    XCTAssertTrue(controller.openTabSearchFromShortcut(allowCollapsedSidebarReveal: false))
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02))

    XCTAssertFalse(controller.debugCollapsedSidebarOverlayVisible)
    XCTAssertEqual(controller.debugSidebarFrameInRoot.minX, 0, accuracy: 0.001)
    XCTAssertEqual(actions, ["open-tab-search"])
    controller.detach()
  }

  @MainActor
  func testCollapsedSearchRequestUsesNativeIntentWithoutRevealingOrResizingSidebar() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 80, y: 120, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    let preferences = try makePreferenceStore()
    defer { preferences.cleanup() }
    var actions: [String] = []
    var geometries: [RadiusNativeBrowserGeometry] = []
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: RadiusNativeBrowserShellState(
        shellId: "collapsed-sidebar-overlay-search",
        sidebarCollapsed: true,
        activeTabId: 1,
        tabs: [RadiusNativeTab(tabId: 1, title: "One", active: true)]
      ),
      intentHandler: { payload in
        if let action = payload["action"] as? String { actions.append(action) }
      },
      geometryHandler: { geometries.append($0) },
      sidebarPreferenceStore: preferences.store
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    let geometry = try XCTUnwrap(geometries.last)
    let frame = controller.debugSidebarFrameInRoot
    XCTAssertTrue(controller.openTabSearchFromShortcut(allowCollapsedSidebarReveal: true))
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02))
    XCTAssertEqual(actions, ["open-tab-search"])
    XCTAssertFalse(controller.debugCollapsedSidebarOverlayVisible)
    XCTAssertTrue(controller.debugSidebarCollapsed)
    XCTAssertEqual(controller.debugSidebarFrameInRoot, frame)
    XCTAssertEqual(controller.debugSidebarOpacity, 0)
    XCTAssertEqual(geometries.last?.viewportRect, geometry.viewportRect)
    XCTAssertEqual(geometries.last?.sidebarFrame, geometry.sidebarFrame)
    controller.detach()
  }

  @MainActor
  func testSidebarToggleShortcutUpdatesNativeStateAndEmitsTheExactMirrorIntent() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 80, y: 120, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    let preferences = try makePreferenceStore()
    defer { preferences.cleanup() }
    var intents: [(action: String, collapsed: Bool?)] = []
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: RadiusNativeBrowserShellState(
        shellId: "sidebar-toggle-shortcut",
        sidebarCollapsed: false,
        activeTabId: 1,
        tabs: [RadiusNativeTab(tabId: 1, title: "One", active: true)]
      ),
      intentHandler: { payload in
        if let action = payload["action"] as? String {
          intents.append((action, payload["collapsed"] as? Bool))
        }
      },
      sidebarPreferenceStore: preferences.store
    )
    XCTAssertTrue(controller.attach())

    XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
    XCTAssertTrue(controller.debugSidebarCollapsed)
    XCTAssertEqual(intents.map(\.action), ["set-sidebar-collapsed"])
    XCTAssertEqual(intents.map(\.collapsed), [true])
    XCTAssertTrue(
      preferences.store.load(
        seed: .init(sidebarWidth: 220),
        minimumWidth: 180,
        maximumWidth: 360
      ).sidebarCollapsed
    )

    controller.update(
      state: RadiusNativeBrowserShellState(
        shellId: "sidebar-toggle-shortcut",
        sidebarCollapsed: false,
        activeTabId: 1,
        contentFullscreen: true,
        tabs: [RadiusNativeTab(tabId: 1, title: "One", active: true)]
      ),
      animated: false
    )
    XCTAssertFalse(controller.requestSidebarToggleFromShortcut())
    XCTAssertTrue(controller.debugSidebarCollapsed)
    XCTAssertEqual(intents.map(\.action), ["set-sidebar-collapsed"])
    controller.detach()
  }

  @MainActor
  func testPersistedNativeCollapseOverridesRendererSeedAndMirrorsOnAttach() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 80, y: 120, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    let preferences = try makePreferenceStore()
    defer { preferences.cleanup() }
    preferences.store.save(.init(sidebarCollapsed: true, sidebarWidth: 220))
    var intents: [[String: Any]] = []
    var geometries: [RadiusNativeBrowserGeometry] = []
    let state = RadiusNativeBrowserShellState(
      shellId: "persisted-sidebar-collapse",
      sidebarCollapsed: false,
      activeTabId: 1,
      singlePaneLayout: RadiusNativeSinglePaneLayout(
        layoutRevision: 7,
        enabled: true,
        targetWebContentsId: 91
      ),
      tabs: [RadiusNativeTab(tabId: 1, title: "One", active: true)]
    )
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: state,
      intentHandler: { intents.append($0) },
      geometryHandler: { geometries.append($0) },
      sidebarPreferenceStore: preferences.store
    )
    controller.debugSetReducedMotion(true)

    XCTAssertTrue(controller.attach())
    XCTAssertTrue(controller.debugSidebarCollapsed)
    XCTAssertNil(try XCTUnwrap(geometries.last).sidebarFrame)
    XCTAssertEqual(intents.count, 1)
    XCTAssertEqual(intents[0]["action"] as? String, "set-sidebar-collapsed")
    XCTAssertEqual(intents[0]["collapsed"] as? Bool, true)

    controller.update(state: state, animated: false)
    XCTAssertTrue(controller.debugSidebarCollapsed)
    XCTAssertEqual(intents.count, 1)
    controller.detach()
  }
}
