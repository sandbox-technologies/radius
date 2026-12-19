import AppKit
import XCTest

@testable import RadiusNativeTabs

final class RadiusTabLayoutTests: XCTestCase {
  func testNativeEmptyGroupPositionsCountLeavesAcrossPinnedSplitAndCollapsedRows() {
    let state = RadiusNativeBrowserShellState(shellId: "native-order", activeTabId: 6,
      tabs: (1...6).map { .init(tabId: $0, title: "Tab \($0)", active: $0 == 6, pinned: $0 == 1) },
      tabGroups: [
        .init(id: "a", name: "A", tabIds: [], kind: "project-chat", nativeOrderIndex: 3),
        .init(id: "g", name: "Collapsed", tabIds: [4, 5], collapsed: true, nativeOrderIndex: 3),
        .init(id: "b", name: "B", tabIds: [], kind: "project-chat", nativeOrderIndex: 5),
        .init(id: "b2", name: "B2", tabIds: [], kind: "project-chat", nativeOrderIndex: 5),
        .init(id: "c", name: "C", tabIds: [], kind: "project-chat", nativeOrderIndex: 6),
      ], splitLayout: .init(slots: [
        .init(id: "pin", root: .leaf(id: "c1", tabId: 1)),
        .init(id: "pair", root: .split(id: "split", axis: .horizontal,
          children: [.leaf(id: "c2", tabId: 2), .leaf(id: "c3", tabId: 3)], sizes: [0.5, 0.5])),
        .init(id: "four", root: .leaf(id: "c4", tabId: 4)), .init(id: "five", root: .leaf(id: "c5", tabId: 5)),
        .init(id: "six", root: .leaf(id: "c6", tabId: 6)),
      ], activeSlotId: "six", focusedCellId: "c6"))
    let items = RadiusTabLayoutEngine.presentationItems(state: state, contentWidth: 220)
    XCTAssertEqual(items.filter { $0.kind == .groupHeader || $0.kind == .tab }.map(\.id),
      ["slot:pair", "group:a", "group:g", "group:b", "group:b2", "slot:six", "group:c"])
  }
  func testChatSeedNeverAppearsInSidebarDuringNavigation() throws {
    let seed = "radius://chat/?radiusPresentationSeed=example"
    for pinned in [false, true] {
      for url in ["", seed] {
        let tab = RadiusNativeTab(tabId: 1, title: seed, url: url, active: true, pinned: pinned)
        let decoded = try JSONDecoder().decode(RadiusNativeTab.self, from: JSONEncoder().encode(tab))
        XCTAssertEqual(decoded.url, url)
        let state = RadiusNativeBrowserShellState(shellId: "test", tabs: [decoded])
        let items = RadiusTabLayoutEngine.presentationItems(state: state, contentWidth: 220)
        XCTAssertEqual(items.first?.title, "New Chat")
      }
    }
    XCTAssertEqual(RadiusNativeTab(tabId: 1, title: "Weekend plans", url: seed).title, "Weekend plans")
  }

  func testLayoutUsesRadiusAsymmetricInsets() {
    let state = RadiusNativeBrowserShellState(
      shellId: "test",
      tabs: [RadiusNativeTab(tabId: 1, title: "One", active: true)]
    )
    let items = RadiusTabLayoutEngine.presentationItems(state: state, contentWidth: 220)

    XCTAssertEqual(items.count, 1)
    XCTAssertEqual(items[0].frame.origin.x, 8)
    XCTAssertEqual(items[0].frame.width, 210)
    XCTAssertEqual(items[0].frame.height, 34)
  }

  func testCollapsedGroupKeepsHeaderAndSelectedChild() {
    let state = RadiusNativeBrowserShellState(
      shellId: "test",
      activeTabId: 2,
      tabs: [
        RadiusNativeTab(tabId: 1, title: "One"),
        RadiusNativeTab(tabId: 2, title: "Two", active: true),
      ],
      tabGroups: [
        RadiusNativeTabGroup(
          id: "group-a",
          name: "Research",
          tabIds: [1, 2],
          collapsed: true
        )
      ]
    )
    let items = RadiusTabLayoutEngine.presentationItems(state: state, contentWidth: 220)

    XCTAssertEqual(items.map(\.id), ["group:group-a", "slot:tab:2", "group-spacer:group-a"])
    XCTAssertEqual(items.filter { $0.kind == .tab }.map(\.tabIds), [[2]])
    XCTAssertTrue(items[0].active)
    XCTAssertTrue(items[0].collapsed)
    XCTAssertEqual(items[0].frame.origin.x, 8)
    XCTAssertEqual(items[0].frame.width, 210)
  }

  func testPinnedTabsUseRadiusAutoFitGridBeforeNormalRows() {
    let state = RadiusNativeBrowserShellState(
      shellId: "test",
      tabs: [
        RadiusNativeTab(tabId: 1, title: "One", pinned: true),
        RadiusNativeTab(tabId: 2, title: "Two", pinned: true),
        RadiusNativeTab(tabId: 3, title: "Three", pinned: true),
        RadiusNativeTab(tabId: 4, title: "Four"),
      ]
    )
    let items = RadiusTabLayoutEngine.presentationItems(state: state, contentWidth: 220)

    XCTAssertEqual(
      items.prefix(3).map(\.kind),
      [
        RadiusTabPresentationKind.pinnedTab,
        RadiusTabPresentationKind.pinnedTab,
        RadiusTabPresentationKind.pinnedTab,
      ]
    )
    XCTAssertEqual(items[0].frame, CGRect(x: 8, y: 8, width: 66, height: 40))
    XCTAssertEqual(items[1].frame, CGRect(x: 80, y: 8, width: 66, height: 40))
    XCTAssertEqual(items[2].frame, CGRect(x: 152, y: 8, width: 66, height: 40))
    XCTAssertEqual(items[3].frame.origin.y, 56)
  }

  func testPinnedGroupsAreProjectedBeforeNormalTabs() {
    let state = RadiusNativeBrowserShellState(
      shellId: "test",
      tabs: [
        RadiusNativeTab(tabId: 1, title: "Normal"),
        RadiusNativeTab(tabId: 2, title: "Pinned Group Tab"),
      ],
      tabGroups: [
        RadiusNativeTabGroup(
          id: "pinned-group",
          name: "Pinned Project",
          tabIds: [2],
          pinned: true
        )
      ]
    )
    let items = RadiusTabLayoutEngine.presentationItems(state: state, contentWidth: 220)

    XCTAssertEqual(
      items.map(\.id),
      ["group:pinned-group", "slot:tab:2", "group-spacer:pinned-group", "slot:tab:1"]
    )
  }

  func testSplitSlotIsOnePresentationNode() {
    let state = RadiusNativeBrowserShellState(
      shellId: "test",
      activeTabId: 2,
      tabs: [
        RadiusNativeTab(tabId: 1, title: "One", faviconStatus: .streaming),
        RadiusNativeTab(tabId: 2, title: "Two", active: true, faviconStatus: .done),
      ],
      splitLayout: RadiusNativeTabLayout(
        slots: [
          RadiusNativeTabSlot(
            id: "slot-a",
            root: .split(
              id: "split-a",
              axis: .horizontal,
              children: [
                .leaf(id: "cell-a", tabId: 1),
                .leaf(id: "cell-b", tabId: 2),
              ],
              sizes: [0.5, 0.5]
            )
          )
        ],
        activeSlotId: "slot-a",
        focusedCellId: "cell-b"
      )
    )
    let items = RadiusTabLayoutEngine.presentationItems(state: state, contentWidth: 220)

    XCTAssertEqual(items.count, 1)
    XCTAssertEqual(items[0].tabIds, [1, 2])
    XCTAssertEqual(items[0].title, "One  ·  Two")
    XCTAssertTrue(items[0].active)
    XCTAssertEqual(items[0].segments.map(\.id), ["cell-a", "cell-b"])
    XCTAssertEqual(items[0].segments.map(\.tabId), [1, 2])
    XCTAssertEqual(items[0].segments.map(\.title), ["One", "Two"])
    XCTAssertEqual(items[0].segments.map(\.active), [false, true])
    XCTAssertEqual(items[0].segments.map(\.faviconStatus), [.streaming, .done])
  }

  func testMotionPlanPreservesStableIdentityAcrossReorder() {
    let first = RadiusNativeBrowserShellState(
      shellId: "test",
      tabs: [
        RadiusNativeTab(tabId: 1, title: "One"),
        RadiusNativeTab(tabId: 2, title: "Two"),
      ]
    )
    let second = RadiusNativeBrowserShellState(
      shellId: "test",
      tabs: [
        RadiusNativeTab(tabId: 2, title: "Two"),
        RadiusNativeTab(tabId: 1, title: "One"),
      ]
    )
    let before = RadiusTabLayoutEngine.presentationItems(state: first, contentWidth: 220)
    let after = RadiusTabLayoutEngine.presentationItems(state: second, contentWidth: 220)
    let plan = RadiusTabLayoutEngine.motionPlan(previous: before, next: after)

    XCTAssertEqual(plan.count, 2)
    XCTAssertTrue(
      plan.allSatisfy {
        if case .move = $0 { return true }
        return false
      })
  }

  func testSplitSlotIdentitySurvivesClosingOneLeaf() {
    let split = RadiusNativeBrowserShellState(
      shellId: "test",
      tabs: [
        RadiusNativeTab(tabId: 1, title: "One"),
        RadiusNativeTab(tabId: 2, title: "Two"),
      ],
      splitLayout: RadiusNativeTabLayout(
        slots: [
          RadiusNativeTabSlot(
            id: "stable-slot",
            root: .split(
              id: "split-a",
              axis: .horizontal,
              children: [
                .leaf(id: "cell-a", tabId: 1),
                .leaf(id: "cell-b", tabId: 2),
              ],
              sizes: [0.5, 0.5]
            )
          )
        ]
      )
    )
    let survivor = RadiusNativeBrowserShellState(
      shellId: "test",
      tabs: [RadiusNativeTab(tabId: 2, title: "Two")],
      splitLayout: RadiusNativeTabLayout(
        slots: [
          RadiusNativeTabSlot(
            id: "stable-slot",
            root: .leaf(id: "cell-b", tabId: 2)
          )
        ]
      )
    )

    let before = RadiusTabSceneBuilder.build(state: split)
    let after = RadiusTabSceneBuilder.build(state: survivor)

    XCTAssertEqual(before.rows.first?.id, "slot:stable-slot")
    XCTAssertEqual(after.rows.first?.id, "slot:stable-slot")
    XCTAssertEqual(before.primitives.first(where: { $0.zIndex > 0 })?.motionID, "slot:stable-slot")
    XCTAssertEqual(after.primitives.first(where: { $0.zIndex > 0 })?.motionID, "slot:stable-slot")
  }

  func testSceneSeparatesGroupSurfaceFromInteractiveRows() {
    let state = RadiusNativeBrowserShellState(
      shellId: "test",
      activeTabId: 2,
      tabs: [
        RadiusNativeTab(tabId: 1, title: "One"),
        RadiusNativeTab(tabId: 2, title: "Two", active: true),
      ],
      tabGroups: [
        RadiusNativeTabGroup(id: "group-a", name: "Group", tabIds: [1, 2])
      ]
    )

    let scene = RadiusTabSceneBuilder.build(state: state)

    XCTAssertEqual(scene.groupSurfaces.count, 1)
    XCTAssertTrue(scene.groupSurfaces[0].active)
    XCTAssertEqual(scene.primitives.filter { $0.kind == .groupSurface }.count, 1)
    XCTAssertEqual(scene.primitives.filter { $0.zIndex > 0 }.count, 3)
    XCTAssertEqual(scene.primitive(at: CGPoint(x: 20, y: 20))?.kind, .groupHeader)
  }

  func testDragInteractionDoesNotOscillateForStationaryOrTinyReverseMotion() {
    let items = [
      RadiusTabPresentationItem(
        id: "slot:one",
        kind: .tab,
        tabIds: [1],
        groupId: nil,
        title: "One",
        active: false,
        pinned: false,
        collapsed: false,
        frame: CGRect(x: 8, y: 8, width: 210, height: 34)
      ),
      RadiusTabPresentationItem(
        id: "slot:two",
        kind: .tab,
        tabIds: [2],
        groupId: nil,
        title: "Two",
        active: false,
        pinned: false,
        collapsed: false,
        frame: CGRect(x: 8, y: 46, width: 210, height: 34)
      ),
    ]
    var machine = RadiusTabInteractionMachine()
    machine.begin(item: items[0], point: CGPoint(x: 20, y: 25))

    XCTAssertEqual(machine.update(point: CGPoint(x: 20, y: 55), items: items)?.itemID, "slot:two")
    XCTAssertEqual(machine.update(point: CGPoint(x: 20, y: 55), items: items)?.itemID, "slot:two")
    XCTAssertEqual(machine.update(point: CGPoint(x: 20, y: 54), items: items)?.itemID, "slot:two")
    XCTAssertEqual(machine.end()?.itemID, "slot:two")
  }

  func testDragProjectionMovesNeighborsWithoutMutatingCommittedOrder() {
    let items = [
      RadiusTabPresentationItem(
        id: "slot:one",
        kind: .tab,
        tabIds: [1],
        groupId: nil,
        title: "One",
        active: false,
        pinned: false,
        collapsed: false,
        frame: CGRect(x: 8, y: 8, width: 210, height: 34)
      ),
      RadiusTabPresentationItem(
        id: "slot:two",
        kind: .tab,
        tabIds: [2],
        groupId: nil,
        title: "Two",
        active: false,
        pinned: false,
        collapsed: false,
        frame: CGRect(x: 8, y: 46, width: 210, height: 34)
      ),
    ]
    var machine = RadiusTabInteractionMachine()
    machine.begin(item: items[0], point: CGPoint(x: 20, y: 25))
    _ = machine.update(point: CGPoint(x: 20, y: 63), items: items)

    let frames = machine.projectedFrames(items: items)
    XCTAssertEqual(frames["slot:one"], items[1].frame)
    XCTAssertEqual(frames["slot:two"], items[0].frame)
    XCTAssertEqual(items.map(\.id), ["slot:one", "slot:two"])
  }

  func testStateCarriesOnlyCrossBoundaryPresentationInputs() throws {
    let data = Data(
      """
      {
        "shellId":"test",
        "sidebarWidth":240
      }
      """.utf8)
    let state = try JSONDecoder().decode(RadiusNativeBrowserShellState.self, from: data)

    XCTAssertEqual(state.sidebarWidth, 240)
    XCTAssertEqual(RadiusNativeTabStyle.radius.metrics.rowHeight, 34)
    XCTAssertEqual(RadiusNativeTabStyle.radius.motion.springResponse, 0.30)
  }

  @MainActor
  func testReducedMotionAppliesFrameAndOpacityImmediately() {
    let view = NSView(frame: CGRect(x: 0, y: 0, width: 10, height: 10))
    let coordinator = RadiusTabMotionCoordinator()
    let configuration = RadiusNativeMotionConfiguration.radiusDefaults
      .respectingReducedMotion(true)

    coordinator.setFrame(
      CGRect(x: 8, y: 12, width: 120, height: 34),
      for: view,
      key: "test-frame",
      animated: true,
      configuration: configuration
    )
    coordinator.setOpacity(
      0.4,
      for: view,
      key: "test-opacity",
      animated: true,
      configuration: configuration
    )

    XCTAssertEqual(view.frame, CGRect(x: 8, y: 12, width: 120, height: 34))
    XCTAssertEqual(view.alphaValue, 0.4, accuracy: 0.001)
  }
}
