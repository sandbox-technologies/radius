import CoreGraphics
import XCTest

@testable import RadiusNativeTabs

final class RadiusSidebarSceneTests: XCTestCase {
  func testReviewQueueShowsEveryTabOnceIncludingCollapsedGroupMembers() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.locale = Locale(identifier: "en_US")
    calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    let monday = calendar.date(from: DateComponents(year: 2026, month: 12, day: 14))!
    let tuesday = calendar.date(byAdding: .day, value: 1, to: monday)!
    let state = RadiusNativeBrowserShellState(shellId: "review", activeTabId: 4,
      tabs: [.init(tabId: 1, title: "Pinned", pinned: true), .init(tabId: 2, title: "Finished", faviconStatus: .done),
        .init(tabId: 3, title: "Grouped", lastMessageAt: monday.timeIntervalSince1970 * 1000), .init(tabId: 4, title: "Current"),
        .init(tabId: 5, title: "Running", faviconStatus: .streaming), .init(tabId: 6, title: "Needs input", needsAttention: true)],
      tabGroups: [.init(id: "g", name: "Group", tabIds: [3], collapsed: true)])
    let scene = RadiusSidebarSceneBuilder.reviewQueue(state: state, firstSeen: [3: tuesday, 4: tuesday],
      base: RadiusSidebarSceneBuilder.build(state: state, style: .sidebarBrowser),
      metrics: RadiusNativeTabStyle.sidebarBrowser.metrics, now: tuesday, calendar: calendar)
    XCTAssertEqual(scene.chromeItems.map(\.title), ["Priority", "Tuesday", "Monday"])
    XCTAssertEqual(scene.rows.flatMap(\.tabIds), [6, 2, 5, 4, 3])
    XCTAssertEqual(scene.rows.filter(\.active).flatMap(\.tabIds), [4])
    XCTAssertEqual(scene.pinnedRows.flatMap(\.tabIds), [1])
  }

  func testReviewQueueRanksCollapsedSplitOnceAndShowsOnlyChatTitles() {
    let state = RadiusNativeBrowserShellState(shellId: "review", activeTabId: 2,
      tabs: [.init(tabId: 1, title: "Finished", faviconStatus: .done),
        .init(tabId: 2, title: "Docs"), .init(tabId: 3, title: "Plan", isChatPane: true),
        .init(tabId: 4, title: "Build", url: "radius://chat/4", needsAttention: true)],
      tabGroups: [.init(id: "g", name: "Group", tabIds: [2, 3, 4], collapsed: true)],
      splitLayout: .init(slots: [.init(id: "slot", root: .split(id: "split", axis: .horizontal,
        children: [.leaf(id: "docs", tabId: 2), .leaf(id: "plan", tabId: 3), .leaf(id: "build", tabId: 4)],
        sizes: [0.3, 0.3, 0.4]))], activeSlotId: "slot", focusedCellId: "docs"))
    let scene = RadiusSidebarSceneBuilder.reviewQueue(state: state, firstSeen: [:],
      base: RadiusSidebarSceneBuilder.build(state: state, style: .sidebarBrowser),
      metrics: RadiusNativeTabStyle.sidebarBrowser.metrics)
    XCTAssertEqual(scene.chromeItems.map(\.title), ["Priority"])
    XCTAssertEqual(scene.rows.map(\.tabIds), [[2, 3, 4], [1]])
    XCTAssertEqual(scene.rows.map(\.title), ["Plan  ·  Build", "Finished"])
    XCTAssertEqual(scene.rows.map(\.active), [true, false])
  }

  func testInterleavedWorktreeGroupsRemainInsideTheirProjectSpace() throws {
    for pinned in [false, true] {
      for collapsed in [false, true] {
        let state = RadiusNativeBrowserShellState(
          shellId: "worktree-spaces", activeTabId: 3,
          tabs: (1...3).map { RadiusNativeTab(tabId: $0, title: "Chat \($0)", active: $0 == 3) },
          tabGroups: [
            RadiusNativeTabGroup(id: "root", name: "Repo", tabIds: [1], pinned: pinned),
            RadiusNativeTabGroup(id: "other", name: "Other", tabIds: [2], pinned: pinned),
            RadiusNativeTabGroup(id: "worktree", name: "Worktree", tabIds: [3], pinned: pinned),
          ],
          tabSections: [
            RadiusNativeTabSection(id: "repo", title: "Repo", groupIds: ["root", "worktree"], collapsed: collapsed),
            RadiusNativeTabSection(id: "other", title: "Other", groupIds: ["other"]),
          ])
        let scene = RadiusSidebarSceneBuilder.build(state: state)
        let worktreeRows = scene.rows.filter { $0.groupId == "worktree" }
        XCTAssertFalse(worktreeRows.isEmpty)
        let otherHeader = try XCTUnwrap(scene.rows.first { $0.kind == .groupHeader && $0.groupId == "other" })
        XCTAssertTrue(worktreeRows.allSatisfy { $0.frame.maxY < otherHeader.frame.minY })
        // A stale collapsed flag from an older build no longer hides a project.
        XCTAssertEqual(scene.rows.filter { $0.kind == .tab }.flatMap(\.tabIds), [1, 3, 2])
        XCTAssertEqual(state.tabGroups.map(\.id), ["root", "other", "worktree"])
        XCTAssertEqual(state.tabs.map(\.tabId), [1, 2, 3])
      }
    }
  }

  func testPinnedAndNamedTabsDoNotCreateAnEmptyRecentSection() {
    let state = RadiusNativeBrowserShellState(shellId: "recent",
      tabs: [.init(tabId: 1, title: "Pinned", pinned: true), .init(tabId: 2, title: "Grouped")],
      tabGroups: [.init(id: "named", name: "Design", tabIds: [2])])
    let scene = RadiusSidebarSceneBuilder.build(state: state, style: .sidebarBrowser)
    XCTAssertEqual(scene.pinnedRows.flatMap(\.tabIds), [1])
    XCTAssertFalse(scene.chromeItems.contains { $0.kind == .defaultGroupHeader })
  }

  func testLooseTabsShareOneRecentSectionAndKeepTheirOrder() throws {
    let state = RadiusNativeBrowserShellState(shellId: "local",
      tabs: (1...3).map { .init(tabId: $0, title: "Chat") },
      tabGroups: [.init(id: "named", name: "Design", tabIds: [2])])
    let scene = RadiusSidebarSceneBuilder.build(state: state, style: .sidebarBrowser)
    let headers = scene.chromeItems.filter { $0.kind == .defaultGroupHeader }
    XCTAssertEqual(headers.map(\.title), ["Recent"])
    XCTAssertEqual(scene.rows.filter { $0.kind == .tab }.flatMap(\.tabIds), [1, 3, 2])
    let review = RadiusSidebarSceneBuilder.reviewQueue(state: state, firstSeen: [:], base: scene,
      metrics: RadiusNativeTabStyle.sidebarBrowser.metrics)
    XCTAssertFalse(review.chromeItems.contains { $0.kind == .defaultGroupHeader })
  }

  func testSidebarPinnedGridAndRegularListShareRowSpacing() throws {
    for count in [1, 8] {
      let state = RadiusNativeBrowserShellState(shellId: "spacing", sidebarWidth: 220,
        tabs: (1...(count + 1)).map { RadiusNativeTab(tabId: $0, title: "Tab", pinned: $0 <= count) })
      let scene = RadiusSidebarSceneBuilder.build(state: state, style: .sidebarBrowser)
      let first = try XCTUnwrap(scene.pinnedRows.first)
      let last = try XCTUnwrap(scene.pinnedRows.last)
      let regular = try XCTUnwrap(scene.rows.first)
      XCTAssertEqual(first.frame.minY, RadiusNativeSidebarBrowserGeometry.headerHeight + 2)
      let header = try XCTUnwrap(scene.chromeItems.first { $0.kind == .defaultGroupHeader })
      XCTAssertEqual(scene.projectsHeaderTop + header.frame.minY - last.frame.maxY, 4)
      XCTAssertEqual(regular.frame.minY - header.frame.maxY, 4)
    }
  }

  func testPinnedGroupDividerHasEqualSpaceOnBothSides() throws {
    for collapsed in [false, true] {
      let state = RadiusNativeBrowserShellState(shellId: "group-spacing",
        tabs: [.init(tabId: 1, title: "Grouped"), .init(tabId: 2, title: "Regular")],
        tabGroups: [.init(id: "pinned", name: "Group", tabIds: [1], collapsed: collapsed, pinned: true)])
      let scene = RadiusSidebarSceneBuilder.build(state: state, style: .sidebarBrowser)
      let surface = try XCTUnwrap(scene.groupSurfaces.first)
      let divider = try XCTUnwrap(scene.chromeItems.first { $0.kind == .projectsBoundary })
      let regular = try XCTUnwrap(scene.rows.first { $0.tabIds == [2] })
      XCTAssertEqual(divider.frame.minY - surface.frame.maxY, 4)
      XCTAssertEqual(divider.frame.height, 1)
      let header = try XCTUnwrap(scene.chromeItems.first { $0.kind == .defaultGroupHeader })
      XCTAssertEqual(header.frame.minY - divider.frame.maxY, 4)
      XCTAssertEqual(regular.frame.minY - header.frame.maxY, 4)
    }
  }

  func testEmptyProjectsAndTabsChromeMatchRadiusVerticalGeometry() {
    let state = RadiusNativeBrowserShellState(
      shellId: "sidebar",
      activeTabId: 1,
      tabs: [RadiusNativeTab(tabId: 1, title: "New Chat", active: true)]
    )

    let scene = RadiusSidebarSceneBuilder.build(state: state)

    XCTAssertEqual(scene.projectsHeaderTop, 45)
    XCTAssertEqual(scene.pinnedSectionHeight, 0)
    XCTAssertEqual(scene.rows.map(\.frame), [CGRect(x: 8, y: 38, width: 210, height: 34)])
    XCTAssertEqual(
      scene.chromeItems.map(\.id),
      ["tabs-header", "new-tab"]
    )
    XCTAssertEqual(
      scene.chromeItems.map(\.frame),
      [
        CGRect(x: 8, y: 0, width: 210, height: 30),
        CGRect(x: 8, y: 76, width: 210, height: 34),
      ]
    )
    XCTAssertEqual(scene.scrollContentHeight, 118)
  }

  func testProjectSectionHasNoHeaderRowAboveItsGroups() {
    let tabs = (1...6).map { RadiusNativeTab(tabId: $0, title: "Tab \($0)", active: $0 == 1) }
    let projectGroup = RadiusNativeTabGroup(
      id: "project-group",
      name: "Radius Native",
      tabIds: [5, 6],
      kind: "project-chat",
      managed: true,
      projectId: "radius-native",
      workspaceKind: "project"
    )
    let state = RadiusNativeBrowserShellState(
      shellId: "sidebar-rich",
      activeTabId: 1,
      tabs: tabs,
      tabGroups: [
        RadiusNativeTabGroup(id: "research", name: "Research", tabIds: [2, 3]),
        RadiusNativeTabGroup(id: "archive", name: "Archive", tabIds: [4], collapsed: true),
        projectGroup,
      ],
      tabSections: [
        RadiusNativeTabSection(
          id: "project:radius-native",
          title: "Radius Native",
          groupIds: [projectGroup.id],
          rootPath: "/tmp/radius-native"
        )
      ]
    )

    let scene = RadiusSidebarSceneBuilder.build(state: state)

    XCTAssertEqual(scene.rows.first?.frame.origin.y, 38)
    // The project's folder row takes the place the section header used to occupy.
    XCTAssertEqual(scene.rows.first(where: { $0.id == "group:project-group" })?.frame.origin.y, 236)
    XCTAssertEqual(scene.chromeItems.first(where: { $0.kind == .newTab })?.frame.origin.y, 358)
    XCTAssertEqual(scene.scrollContentHeight, 400)
  }

  func testStaleCollapsedProjectSectionStillShowsItsGroups() {
    let state = RadiusNativeBrowserShellState(
      shellId: "sidebar-collapsed",
      tabs: [RadiusNativeTab(tabId: 1, title: "One")],
      tabGroups: [
        RadiusNativeTabGroup(
          id: "project-group",
          name: "Project",
          tabIds: [1],
          kind: "project-chat",
          managed: true,
          projectId: "project"
        )
      ],
      tabSections: [
        RadiusNativeTabSection(
          id: "project:project",
          title: "Project",
          groupIds: ["project-group"],
          collapsed: true
        )
      ]
    )

    let scene = RadiusSidebarSceneBuilder.build(state: state)

    XCTAssertEqual(scene.rows.filter { $0.kind == .tab }.flatMap(\.tabIds), [1])
    XCTAssertEqual(scene.chromeItems.last?.kind, .newTab)
    XCTAssertEqual(state.tabs.map(\.tabId), [1])
  }

  func testClearTabsCapabilityIsDerivedFromCommittedTabsAndNativePendingState() {
    let state = RadiusNativeBrowserShellState(
      shellId: "sidebar-clear",
      tabs: [
        RadiusNativeTab(tabId: 1, title: "Pinned", pinned: true),
        RadiusNativeTab(tabId: 2, title: "Pinned group"),
        RadiusNativeTab(tabId: 3, title: "Clearable"),
      ],
      tabGroups: [
        RadiusNativeTabGroup(id: "pinned-group", name: "Pinned group", tabIds: [2], pinned: true)
      ]
    )

    XCTAssertEqual(RadiusSidebarSceneBuilder.clearableTabIds(in: state), [3])
    XCTAssertEqual(
      RadiusSidebarSceneBuilder.build(state: state)
        .chromeItems.first(where: { $0.kind == .tabsHeader })?.enabled,
      true
    )
    XCTAssertEqual(
      RadiusSidebarSceneBuilder.build(state: state, clearTabsPending: true)
        .chromeItems.first(where: { $0.kind == .tabsHeader })?.enabled,
      false
    )

    let protectedState = RadiusNativeBrowserShellState(
      shellId: "sidebar-clear-protected",
      tabs: Array(state.tabs.prefix(2)),
      tabGroups: state.tabGroups
    )
    XCTAssertEqual(RadiusSidebarSceneBuilder.clearableTabIds(in: protectedState), [])
    XCTAssertEqual(
      RadiusSidebarSceneBuilder.build(state: protectedState)
        .chromeItems.first(where: { $0.kind == .tabsHeader })?.enabled,
      false
    )
  }
}
