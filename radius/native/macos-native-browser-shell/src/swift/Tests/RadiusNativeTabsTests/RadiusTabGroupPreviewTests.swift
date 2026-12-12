import CoreGraphics
import XCTest
@testable import RadiusNativeTabs

final class RadiusTabGroupPreviewTests: XCTestCase {
  private func tab(
    _ id: Int,
    pinned: Bool = false
  ) -> RadiusNativeTab {
    RadiusNativeTab(tabId: id, title: "Tab \(id)", pinned: pinned)
  }

  private func item(
    _ id: String,
    kind: RadiusTabPresentationKind = .tab,
    tabIds: [Int],
    groupId: String? = nil,
    pinned: Bool = false,
    collapsed: Bool = false,
    y: CGFloat,
    height: CGFloat = 34
  ) -> RadiusTabPresentationItem {
    RadiusTabPresentationItem(
      id: id,
      kind: kind,
      tabIds: tabIds,
      groupId: groupId,
      title: id,
      active: false,
      pinned: pinned,
      collapsed: collapsed,
      frame: CGRect(
        x: groupId == nil ? 8 : 40,
        y: y,
        width: groupId == nil ? 210 : 172,
        height: height
      )
    )
  }

  private func groupItems(
    groupId: String,
    tabIds: [Int],
    y: CGFloat,
    pinned: Bool = false,
    collapsed: Bool = false
  ) -> [RadiusTabPresentationItem] {
    var result = [item(
      "group:\(groupId)",
      kind: .groupHeader,
      tabIds: tabIds,
      groupId: groupId,
      pinned: pinned,
      collapsed: collapsed,
      y: y
    )]
    guard !collapsed else { return result }
    for (index, tabId) in tabIds.enumerated() {
      result.append(item(
        "tab:\(tabId)",
        tabIds: [tabId],
        groupId: groupId,
        pinned: pinned,
        y: y + 38 + CGFloat(index * 38)
      ))
    }
    result.append(item(
      "group-spacer:\(groupId)",
      kind: .groupSpacer,
      tabIds: [],
      groupId: groupId,
      pinned: pinned,
      y: y + 38 + CGFloat(tabIds.count * 38),
      height: 4
    ))
    return result
  }

  func testExternalTopEntryUsesTheExactRadiusGate() throws {
    let state = RadiusNativeBrowserShellState(
      shellId: "top-entry",
      tabs: [tab(1), tab(2), tab(3)],
      tabGroups: [RadiusNativeTabGroup(id: "a", name: "A", tabIds: [2, 3])]
    )
    let source = item("tab:1", tabIds: [1], y: 0)
    let items = [source] + groupItems(groupId: "a", tabIds: [2, 3], y: 50)
    var machine = RadiusTabDragPlacementMachine()
    machine.begin(source: source, draggedTabIds: [1], state: state, point: source.frame.center)

    let before = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 31),
      draggedFrame: CGRect(x: 8, y: 14, width: 210, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(before.placement.previewShape, .normal)

    let atGate = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 32),
      draggedFrame: CGRect(x: 8, y: 15, width: 210, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(atGate.placement.groupId, "a")
    XCTAssertEqual(atGate.placement.previewShape, .grouped)
  }

  func testTopExitAndReentryUseDistinctThresholds() throws {
    let state = RadiusNativeBrowserShellState(
      shellId: "top-exit",
      tabs: [tab(1), tab(2)],
      tabGroups: [RadiusNativeTabGroup(id: "a", name: "A", tabIds: [1, 2])]
    )
    let items = groupItems(groupId: "a", tabIds: [1, 2], y: 50)
    let source = try XCTUnwrap(items.first(where: { $0.id == "tab:1" }))
    var machine = RadiusTabDragPlacementMachine()
    machine.begin(source: source, draggedTabIds: [1], state: state, point: source.frame.center)

    let onExitLine = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 67),
      draggedFrame: CGRect(x: 40, y: 50, width: 172, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(onExitLine.placement.groupId, "a")

    let exited = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 66),
      draggedFrame: CGRect(x: 40, y: 49, width: 172, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(exited.placement.previewShape, .normal)
    XCTAssertEqual(exited.memory.lastExitedGroupId, "a")
    XCTAssertEqual(exited.previewState.kind, .exitingGroup)
    XCTAssertEqual(exited.previewState.targetGroupId, "a")

    let shallowReverse = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 78),
      draggedFrame: CGRect(x: 8, y: 61, width: 210, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(shallowReverse.placement.previewShape, .normal)

    let reentered = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 79),
      draggedFrame: CGRect(x: 40, y: 62, width: 172, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(reentered.placement.groupId, "a")
  }

  func testBottomExitAndReentryUseDistinctThresholds() throws {
    let state = RadiusNativeBrowserShellState(
      shellId: "bottom-exit",
      tabs: [tab(1), tab(2)],
      tabGroups: [RadiusNativeTabGroup(id: "a", name: "A", tabIds: [1, 2])]
    )
    let items = groupItems(groupId: "a", tabIds: [1, 2], y: 50)
    let source = try XCTUnwrap(items.first(where: { $0.id == "tab:2" }))
    var machine = RadiusTabDragPlacementMachine()
    machine.begin(source: source, draggedTabIds: [2], state: state, point: source.frame.center)

    let onExitLine = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 148),
      draggedFrame: CGRect(x: 40, y: 131, width: 172, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(onExitLine.placement.groupId, "a")

    let exited = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 149),
      draggedFrame: CGRect(x: 40, y: 132, width: 172, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(exited.placement.previewShape, .normal)

    let shallowReverse = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 137),
      draggedFrame: CGRect(x: 8, y: 120, width: 210, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(shallowReverse.placement.previewShape, .normal)

    let reentered = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 136),
      draggedFrame: CGRect(x: 40, y: 119, width: 172, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(reentered.placement.groupId, "a")
  }

  func testCrossGroupHandoffContainsANormalFrame() throws {
    let state = RadiusNativeBrowserShellState(
      shellId: "cross-group",
      tabs: [tab(1), tab(2)],
      tabGroups: [
        RadiusNativeTabGroup(id: "a", name: "A", tabIds: [1]),
        RadiusNativeTabGroup(id: "b", name: "B", tabIds: [2]),
      ]
    )
    let groupA = groupItems(groupId: "a", tabIds: [1], y: 20)
    let groupB = groupItems(groupId: "b", tabIds: [2], y: 104)
    let items = groupA + groupB
    let source = try XCTUnwrap(items.first(where: { $0.id == "tab:1" }))
    var machine = RadiusTabDragPlacementMachine()
    machine.begin(source: source, draggedTabIds: [1], state: state, point: source.frame.center)

    let neutral = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 91),
      draggedFrame: CGRect(x: 40, y: 74, width: 172, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(neutral.placement.previewShape, .normal)
    XCTAssertNil(neutral.placement.groupId)
    XCTAssertEqual(neutral.previewState.kind, .outside)

    let enteredB = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 121),
      draggedFrame: CGRect(x: 40, y: 104, width: 172, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(enteredB.placement.groupId, "b")
  }

  func testSinglePointerJumpBetweenClearedGroupsAdmitsDestinationBeforeRelease() throws {
    let state = RadiusNativeBrowserShellState(
      shellId: "cross-group-coalesced",
      tabs: [tab(1), tab(2), tab(3), tab(4)],
      tabGroups: [
        RadiusNativeTabGroup(id: "a", name: "A", tabIds: [1, 2]),
        RadiusNativeTabGroup(id: "b", name: "B", tabIds: [3, 4]),
      ]
    )
    let items = groupItems(groupId: "a", tabIds: [1, 2], y: 20)
      + groupItems(groupId: "b", tabIds: [3, 4], y: 180)
    for (sourceID, targetID, groupID): (Int, Int, String) in [(1, 3, "b"), (4, 1, "a")] {
      let source = try XCTUnwrap(items.first(where: { $0.id == "tab:\(sourceID)" }))
      let target = try XCTUnwrap(items.first(where: { $0.id == "tab:\(targetID)" }))
      var machine = RadiusTabDragPlacementMachine()
      machine.begin(source: source, draggedTabIds: [sourceID], state: state, point: source.frame.center)
      let point = CGPoint(x: target.frame.midX, y: target.frame.maxY - 3)
      let decision = try XCTUnwrap(machine.update(
        point: point,
        draggedFrame: CGRect(x: 40, y: point.y - 17, width: 172, height: 34),
        state: state, items: items, projectsHeaderTop: -100, projectsBoundaryMaxY: 0,
        sidebarWidth: 220
      ))
      XCTAssertEqual(decision.placement.groupId, groupID)
      XCTAssertEqual(decision.placement.groupTabIndex, 1)
      XCTAssertEqual(decision.previewState.kind, .insideGroup)
      XCTAssertEqual(decision.memory, RadiusTabDragMemory())
      XCTAssertTrue(decision.structuralProjectionRequired)
      let drop = try XCTUnwrap(decision.resolvedDrop(source: source, state: state, items: items))
      XCTAssertEqual(drop.targetGroupId, groupID)
      XCTAssertEqual(drop.targetGroupTabIndex, 1)
    }
  }

  func testCollapsedGroupNeedsExplicitDwellAdmission() throws {
    let state = RadiusNativeBrowserShellState(
      shellId: "collapsed",
      tabs: [tab(1), tab(2)],
      tabGroups: [RadiusNativeTabGroup(id: "a", name: "A", tabIds: [2], collapsed: true)]
    )
    let source = item("tab:1", tabIds: [1], y: 0)
    let items = [source] + groupItems(groupId: "a", tabIds: [2], y: 50, collapsed: true)
    var machine = RadiusTabDragPlacementMachine()
    machine.begin(source: source, draggedTabIds: [1], state: state, point: source.frame.center)
    let frame = CGRect(x: 8, y: 50, width: 210, height: 34)

    let blocked = try XCTUnwrap(machine.update(
      point: frame.center,
      draggedFrame: frame,
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(blocked.placement.previewShape, .normal)

    let admitted = try XCTUnwrap(machine.update(
      point: CGPoint(x: frame.midX, y: frame.midY + 1),
      draggedFrame: frame.offsetBy(dx: 0, dy: 1),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220,
      allowedCollapsedGroupIds: ["a"]
    ))
    XCTAssertEqual(admitted.placement.groupId, "a")
  }

  func testStructuralProjectionMovesMembershipAndExpandsTargetSurface() throws {
    let state = RadiusNativeBrowserShellState(
      shellId: "projection",
      tabs: [tab(1), tab(2), tab(3)],
      tabGroups: [RadiusNativeTabGroup(id: "a", name: "A", tabIds: [2, 3], nameLoading: true, nameGeneration: 2)]
    )
    let source = item("tab:1", tabIds: [1], y: 0)
    let presentation = RadiusTabDragPresentationBuilder.make(source: source)
    let decision = RadiusTabDragPlacementDecision(
      placement: .group(groupId: "a", orderIndex: 0, tabIndex: 0),
      previewState: RadiusTabDragPreviewState(
        kind: .insideGroup,
        direction: .down,
        sourceGroupId: nil,
        targetGroupId: "a",
        targetGroupTabIndex: 0,
        targetOrderIndex: 0
      ),
      memory: .init(),
      sourceGroupPlaceholderSide: nil,
      sourceOrderIndex: 0,
      structuralProjectionRequired: true,
      targetItemID: "tab:2",
      targetPosition: .before
    )

    let projection = RadiusTabDragSceneProjector.project(
      state: state,
      presentation: presentation,
      source: source,
      decision: decision
    )
    XCTAssertEqual(
      projection.state.tabGroups.first(where: { $0.id == "a" })?.tabIds,
      [1, 2, 3]
    )
    XCTAssertEqual(projection.ghostItem.groupId, "a")
    XCTAssertTrue(projection.state.tabGroups.first(where: { $0.id == "a" })?.nameLoading == true)
    XCTAssertEqual(projection.state.tabGroups.first(where: { $0.id == "a" })?.nameGeneration, 2)
    XCTAssertEqual(projection.ghostItem.kind, .tab)
    XCTAssertEqual(projection.visibleGroupBackgroundId, "a")
    XCTAssertEqual(
      projection.scene.rows.first(where: { $0.tabIds == [1] })?.frame.minX,
      CGFloat(RadiusNativeTabMetrics.radiusDefaults.groupedLeftInset)
    )
    XCTAssertEqual(
      projection.scene.groupSurfaces.first(where: { $0.groupId == "a" })?.frame.height,
      120
    )
  }

  func testLastTabLeavingGroupKeepsExplicitEmptySourcePlaceholder() throws {
    let state = RadiusNativeBrowserShellState(
      shellId: "source-placeholder",
      tabs: [tab(1), tab(2)],
      tabGroups: [
        RadiusNativeTabGroup(id: "source", name: "Source", tabIds: [1]),
        RadiusNativeTabGroup(id: "target", name: "Target", tabIds: [2]),
      ]
    )
    let source = item("tab:1", tabIds: [1], groupId: "source", y: 46)
    let presentation = RadiusTabDragPresentationBuilder.make(source: source)
    let decision = RadiusTabDragPlacementDecision(
      placement: .group(groupId: "target", orderIndex: 0, tabIndex: 0),
      previewState: RadiusTabDragPreviewState(
        kind: .insideGroup,
        direction: .down,
        sourceGroupId: "source",
        targetGroupId: "target",
        targetGroupTabIndex: 0,
        targetOrderIndex: 0
      ),
      memory: .init(),
      sourceGroupPlaceholderSide: nil,
      sourceOrderIndex: 0,
      structuralProjectionRequired: true,
      targetItemID: "tab:2",
      targetPosition: .before
    )

    let projection = RadiusTabDragSceneProjector.project(
      state: state,
      presentation: presentation,
      source: source,
      decision: decision
    )
    XCTAssertEqual(projection.previewEmptyGroupIds, ["source"])
    XCTAssertNotNil(projection.scene.rows.first(where: { $0.id == "group:source" }))
    XCTAssertNotNil(projection.scene.rows.first(where: { $0.id == "group-empty:source" }))
    XCTAssertNotNil(projection.scene.rows.first(where: { $0.id == "group-spacer:source" }))
  }

  func testEmptySourcePlaceholderSideBreaksTheEqualIndexTie() throws {
    let state = RadiusNativeBrowserShellState(
      shellId: "source-placeholder-side",
      tabs: [tab(1), tab(2)],
      tabGroups: [
        RadiusNativeTabGroup(id: "source", name: "Source", tabIds: [1]),
        RadiusNativeTabGroup(
          id: "stale-empty",
          name: "Stale",
          tabIds: [],
          emptyGroupOrderIndex: 2
        ),
      ]
    )
    let source = item("tab:1", tabIds: [1], groupId: "source", y: 46)
    let presentation = RadiusTabDragPresentationBuilder.make(source: source)

    func projection(
      side: RadiusTabSourceGroupPlaceholderSide
    ) -> RadiusTabDragProjectedScene {
      RadiusTabDragSceneProjector.project(
        state: state,
        presentation: presentation,
        source: source,
        decision: RadiusTabDragPlacementDecision(
          placement: .normal(orderIndex: 0),
          previewState: RadiusTabDragPreviewState(
            kind: .outside,
            direction: .down,
            sourceGroupId: "source",
            targetGroupId: nil,
            targetGroupTabIndex: nil,
            targetOrderIndex: 0
          ),
          memory: .init(),
          sourceGroupPlaceholderSide: side,
          sourceOrderIndex: 0,
          structuralProjectionRequired: true,
          targetItemID: "tab:2",
          targetPosition: .before
        )
      )
    }

    let before = projection(side: .beforeDraggedTab)
    let beforeIDs = before.scene.rows.map(\.id)
    XCTAssertLessThan(
      try XCTUnwrap(beforeIDs.firstIndex(of: "group:source")),
      try XCTUnwrap(beforeIDs.firstIndex(of: "slot:tab:1"))
    )

    let after = projection(side: .afterDraggedTab)
    let afterIDs = after.scene.rows.map(\.id)
    XCTAssertLessThan(
      try XCTUnwrap(afterIDs.firstIndex(of: "slot:tab:1")),
      try XCTUnwrap(afterIDs.firstIndex(of: "group:source"))
    )
    XCTAssertFalse(after.state.tabGroups.contains(where: { $0.id == "stale-empty" }))
  }

  func testSplitProjectionMovesTheCompleteCollectionIntoTheGroup() throws {
    let state = RadiusNativeBrowserShellState(
      shellId: "split-projection",
      tabs: [tab(1), tab(2), tab(3)],
      tabGroups: [RadiusNativeTabGroup(id: "a", name: "A", tabIds: [3])],
      splitLayout: RadiusNativeTabLayout(slots: [
        RadiusNativeTabSlot(
          id: "slot:split",
          root: .split(
            id: "split",
            axis: .horizontal,
            children: [
              .leaf(id: "cell:1", tabId: 1),
              .leaf(id: "cell:2", tabId: 2),
            ],
            sizes: [0.5, 0.5]
          )
        ),
      ])
    )
    let source = try XCTUnwrap(RadiusTabLayoutEngine.presentationItems(
      state: state,
      contentWidth: 220
    ).first(where: { $0.tabIds == [1, 2] }))
    let segment = try XCTUnwrap(source.segments.first(where: { $0.tabId == 1 }))
    let presentation = RadiusTabDragPresentationBuilder.make(source: source, segment: segment)
    let decision = RadiusTabDragPlacementDecision(
      placement: .group(groupId: "a", orderIndex: 1, tabIndex: 0),
      previewState: RadiusTabDragPreviewState(
        kind: .insideGroup,
        direction: .down,
        sourceGroupId: nil,
        targetGroupId: "a",
        targetGroupTabIndex: 0,
        targetOrderIndex: 1
      ),
      memory: .init(),
      sourceGroupPlaceholderSide: nil,
      sourceOrderIndex: 0,
      structuralProjectionRequired: true,
      targetItemID: "tab:3",
      targetPosition: .before
    )
    let projection = RadiusTabDragSceneProjector.project(
      state: state,
      presentation: presentation,
      source: source,
      decision: decision
    )

    let rows = projection.scene.pinnedRows + projection.scene.rows
    let tabRows = rows.filter { $0.kind == .tab || $0.kind == .pinnedTab }
    XCTAssertEqual(tabRows.filter { $0.tabIds.contains(1) }.count, 1)
    XCTAssertEqual(tabRows.filter { $0.tabIds.contains(2) }.count, 1)
    XCTAssertEqual(rows.first(where: { $0.id == source.id })?.tabIds, [1, 2])
    XCTAssertEqual(rows.first(where: { $0.id == source.id })?.groupId, "a")
    XCTAssertEqual(projection.state.splitLayout, state.splitLayout)
    XCTAssertEqual(projection.ghostItem.segments.map(\.tabId), [1, 2])
    XCTAssertEqual(projection.state.tabGroups.first(where: { $0.id == "a" })?.tabIds, [1, 2, 3])
  }

  func testStructuralProjectionLatchSurvivesReentryToTheSourceGroup() throws {
    let state = RadiusNativeBrowserShellState(
      shellId: "structural-latch",
      tabs: [tab(1), tab(2)],
      tabGroups: [RadiusNativeTabGroup(id: "a", name: "A", tabIds: [1, 2])]
    )
    let items = groupItems(groupId: "a", tabIds: [1, 2], y: 50)
    let source = try XCTUnwrap(items.first(where: { $0.id == "tab:1" }))
    var machine = RadiusTabDragPlacementMachine()
    machine.begin(source: source, draggedTabIds: [1], state: state, point: source.frame.center)

    let outside = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 66),
      draggedFrame: CGRect(x: 40, y: 49, width: 172, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertTrue(outside.structuralProjectionRequired)

    let reentered = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 79),
      draggedFrame: CGRect(x: 40, y: 62, width: 172, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    XCTAssertEqual(reentered.placement.groupId, "a")
    XCTAssertTrue(reentered.structuralProjectionRequired)
  }

  func testPlacementAndReleaseShareOneCanonicalTarget() throws {
    let state = RadiusNativeBrowserShellState(
      shellId: "canonical-release",
      tabs: [tab(1), tab(2), tab(3)],
      tabGroups: [RadiusNativeTabGroup(id: "a", name: "A", tabIds: [2, 3])]
    )
    let source = item("tab:1", tabIds: [1], y: 0)
    let items = [source] + groupItems(groupId: "a", tabIds: [2, 3], y: 50)
    var machine = RadiusTabDragPlacementMachine()
    machine.begin(source: source, draggedTabIds: [1], state: state, point: source.frame.center)
    let decision = try XCTUnwrap(machine.update(
      point: CGPoint(x: 80, y: 105),
      draggedFrame: CGRect(x: 40, y: 88, width: 172, height: 34),
      state: state,
      items: items,
      projectsHeaderTop: -100,
      projectsBoundaryMaxY: 0,
      sidebarWidth: 220
    ))
    let drop = try XCTUnwrap(decision.resolvedDrop(source: source, state: state, items: items))

    XCTAssertEqual(decision.placement.groupId, drop.targetGroupId)
    XCTAssertEqual(decision.placement.groupTabIndex, drop.targetGroupTabIndex)
    XCTAssertEqual(decision.placement.orderIndex, drop.index)
    XCTAssertEqual(decision.placement.previewShape, .grouped)
  }

  func testWholeGroupProjectionMovesBetweenPinnedAndNormalSections() throws {
    let state = RadiusNativeBrowserShellState(
      shellId: "group-pin",
      tabs: [tab(1), tab(2), tab(3)],
      tabGroups: [
        RadiusNativeTabGroup(id: "a", name: "A", tabIds: [1, 2], nameLoading: true, nameGeneration: 3),
        RadiusNativeTabGroup(id: "b", name: "B", tabIds: [3], pinned: true),
      ]
    )
    let drop = RadiusResolvedGroupDrop(
      targetItem: nil,
      index: 0,
      targetPinned: true,
      targetSectionIndex: 1
    )
    let projection = try XCTUnwrap(RadiusGroupDragSceneProjector.project(
      state: state,
      groupId: "a",
      drop: drop
    ))

    XCTAssertTrue(projection.state.tabGroups.first(where: { $0.id == "a" })?.pinned == true)
    XCTAssertTrue(projection.state.tabGroups.first(where: { $0.id == "a" })?.nameLoading == true)
    XCTAssertEqual(projection.state.tabGroups.first(where: { $0.id == "a" })?.nameGeneration, 3)
    XCTAssertEqual(projection.state.tabs.prefix(2).map(\.tabId), [1, 2])
    XCTAssertTrue(projection.state.tabs.prefix(2).allSatisfy(\.pinned))
    let headers = projection.scene.rows.filter { $0.kind == .groupHeader }
    XCTAssertEqual(headers.map(\.groupId), ["b", "a"])
  }
}

private extension CGRect {
  var center: CGPoint { CGPoint(x: midX, y: midY) }
}
