import XCTest
@testable import RadiusNativeTabs

final class RadiusSidebarSceneCacheTests: XCTestCase {
  private func state(revision: Int = 1, active: Int? = 1, width: Double = 220,
                     collapsed: Bool = false, tabs: [RadiusNativeTab]? = nil,
                     groups: [RadiusNativeTabGroup] = [],
                     sections: [RadiusNativeTabSection] = [],
                     layout: RadiusNativeTabLayout = .init()) -> RadiusNativeBrowserShellState {
    .init(revision: revision, nativeRevision: revision, nativeLayoutRevision: revision,
          shellId: "scene-cache-test", activeTabId: active, sidebarWidth: width,
          projectsCollapsed: collapsed,
          tabs: tabs ?? [.init(tabId: 1, title: "One"), .init(tabId: 2, title: "Two")],
          tabGroups: groups, tabSections: sections, splitLayout: layout)
  }

  func testProtocolRevisionOnlyChangesReusePresentationProjection() {
    var cache = RadiusSidebarSceneCache()
    let first = cache.build(state: state())
    for revision in 2...100 {
      XCTAssertEqual(cache.build(state: state(revision: revision)), first)
    }
    XCTAssertEqual(cache.debugBuildCount, 1)
  }

  func testEveryTransitiveStateInputInvalidatesAndMatchesUncachedBuilder() {
    let group = RadiusNativeTabGroup(id: "g", name: "Group", tabIds: [1], pinned: true)
    let mutations = [
      state(active: 2), state(width: 300), state(collapsed: true),
      state(tabs: [.init(tabId: 2, title: "Renamed", loading: true), .init(tabId: 1, title: "One")]),
      state(groups: [group]),
      state(sections: [.init(id: "s", title: "Section", groupIds: ["g"])]),
      state(layout: .init(slots: [.init(id: "slot", root: .leaf(id: "cell", tabId: 2))], activeSlotId: "slot", focusedCellId: "cell")),
    ]
    for mutation in mutations {
      var cache = RadiusSidebarSceneCache()
      _ = cache.build(state: state())
      let scene = cache.build(state: mutation)
      XCTAssertEqual(scene, RadiusSidebarSceneBuilder.build(state: mutation))
      XCTAssertEqual(cache.debugBuildCount, 2)
    }
  }

  func testRecentHeadingRemainsConsistentAcrossSpaces() {
    var cache = RadiusSidebarSceneCache()
    func title(space: String, shell: String) -> String? {
      let state = RadiusNativeBrowserShellState(shellId: shell,
        spaces: [.init(id: space, name: "Home", color: "blue", active: true)],
        tabs: [.init(tabId: 1, title: "Chat")])
      return cache.build(state: state, style: .sidebarBrowser).chromeItems.first { $0.kind == .defaultGroupHeader }?.title
    }
    let original = title(space: "space-one", shell: "first")
    XCTAssertEqual(original, "Recent")
    XCTAssertEqual(title(space: "space-two", shell: "first"), original)
    XCTAssertEqual(title(space: "space-one", shell: "restored"), original)
  }

  func testPreviewCommandStateAndStyleInvalidate() {
    var cache = RadiusSidebarSceneCache()
    let input = state()
    _ = cache.build(state: input)
    _ = cache.build(state: input, previewEmptyGroupIds: ["g"])
    XCTAssertEqual(cache.debugBuildCount, 2)
    let pending = cache.build(state: input, previewEmptyGroupIds: ["g"], clearTabsPending: true)
    XCTAssertEqual(cache.debugBuildCount, 3)
    XCTAssertEqual(pending, RadiusSidebarSceneBuilder.build(state: input, previewEmptyGroupIds: ["g"], clearTabsPending: true))
    let reducedMotionStyle = RadiusNativeTabStyle(metrics: .radiusDefaults,
      motion: RadiusNativeMotionConfiguration.radiusDefaults.respectingReducedMotion(true),
      appearance: .radiusDefaults)
    _ = cache.build(state: input, style: reducedMotionStyle)
    XCTAssertEqual(cache.debugBuildCount, 4)
  }

  func testCacheIsBoundedToLastProjectionAndResetReleasesIt() {
    var cache = RadiusSidebarSceneCache()
    var other = RadiusSidebarSceneCache()
    _ = cache.build(state: state())
    _ = cache.build(state: state(active: 2))
    _ = cache.build(state: state())
    XCTAssertEqual(cache.debugBuildCount, 3)
    _ = other.build(state: state())
    XCTAssertEqual(other.debugBuildCount, 1)
    cache.reset()
    _ = cache.build(state: state())
    XCTAssertEqual(cache.debugBuildCount, 4)
  }
}
