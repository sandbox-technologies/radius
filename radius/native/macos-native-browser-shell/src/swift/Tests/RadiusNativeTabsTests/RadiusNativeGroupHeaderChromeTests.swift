import CoreGraphics
import XCTest
@testable import RadiusNativeTabs

/// Value/layout/fence checks only. No NSView, window, profile or GUI is created.
final class RadiusNativeGroupHeaderChromeTests: XCTestCase {
  private func model(projectID: String? = nil, workspace: String? = nil,
      collapsed: Bool = false, managed: Bool = false, kind: String? = nil,
      id: String = "group") -> RadiusNativeGroupHeaderChrome {
    .init(group: .init(id: id, name: "Research", tabIds: [1], collapsed: collapsed,
      kind: kind, managed: managed, projectId: projectID, workspaceKind: workspace),
      collapsed: collapsed, preview: .init(sources: ["owned-data"], totalCount: 1))
  }

  func testEveryFolderUsesTheSameNewChatAndDisclosureControls() {
    for collapsed in [false, true] {
      for group in [model(collapsed: collapsed), model(projectID: "project", collapsed: collapsed),
                    model(projectID: "worktree", workspace: "worktree", collapsed: collapsed),
                    model(collapsed: collapsed, managed: true, kind: "project-chat")] {
        XCTAssertNil(group.leadingGlyph)
        XCTAssertFalse(group.worktree)
        XCTAssertFalse(group.showsProjectMenu)
        XCTAssertEqual(group.displayTitle, "Research")
        XCTAssertEqual(group.toggleLabel, collapsed ? "Expand folder" : "Collapse folder")
        XCTAssertEqual(group.disclosureRotation, collapsed ? -.pi / 2 : 0)
        XCTAssertEqual(group.trailingCommand, .newTabInGroup)
        XCTAssertEqual(group.trailingLabel, "New chat in folder")
        XCTAssertEqual(group.trailingGlyph, .groupClose)
        XCTAssertEqual(group.trailingRotation, .pi / 4, "Rotate the cross to draw a plus")
        XCTAssertEqual(group.trailingSize, 13)
        XCTAssertEqual(group.trailingStroke, 2.2)
      }
    }
    XCTAssertFalse(model(projectID: "").project)
    XCTAssertFalse(model(managed: true, kind: "project-chat").project)
    XCTAssertTrue(model(projectID: "project").project)
  }

  func testThinHeaderReservesTrailingControlsAcrossWidthsAndTitleLengths() {
    for width: CGFloat in [50, 170, 210, 238, 256, 350] {
      for origin in [CGPoint.zero, CGPoint(x: 7.5, y: 3.5)] {
        let bounds = CGRect(origin: origin, size: .init(width: width, height: 24))
        for group in [model(), model(projectID: "repo"), model(workspace: "worktree", collapsed: true)] {
          for titleWidth: CGFloat in [0, 40, 500] {
            let boxes = group.geometry(in: bounds, naturalTitleWidth: titleWidth)
            XCTAssertEqual(boxes.leading, .zero)
            XCTAssertEqual(boxes.worktree, .zero)
            XCTAssertEqual(boxes.projectMenu, .zero)
            XCTAssertEqual(boxes.disclosure, CGRect(x: bounds.maxX - 28, y: bounds.minY + 2,
              width: 20, height: 20))
            XCTAssertEqual(boxes.trailing, boxes.disclosure.offsetBy(dx: -20, dy: 0))
            XCTAssertEqual(boxes.title.minX, bounds.minX + 8)
            XCTAssertEqual(boxes.title.width, min(titleWidth, max(0, width - 58)))
          }
        }
      }
    }
  }

  func testProjectSectionMappingDoesNotAddMenusToFolderRows() {
    let groups = [
      RadiusNativeTabGroup(id: "wt", name: "feature", tabIds: [1], projectId: "repo-wt", workspaceKind: "worktree"),
      RadiusNativeTabGroup(id: "root", name: "repo", tabIds: [2], projectId: "repo", workspaceKind: "project"),
      RadiusNativeTabGroup(id: "only-wt", name: "fix", tabIds: [3], projectId: "other-wt", workspaceKind: "worktree"),
      RadiusNativeTabGroup(id: "plain", name: "Plain", tabIds: [4]),
    ]
    let state = RadiusNativeBrowserShellState(shellId: "menus",
      tabs: (1...4).map { RadiusNativeTab(tabId: $0, title: "\($0)") }, tabGroups: groups,
      tabSections: [
        .init(id: "repo", title: "repo", groupIds: ["wt", "root"]),
        .init(id: "other", title: "other", groupIds: ["only-wt"]),
        .init(id: "plain-section", title: "Plain", groupIds: ["plain"]),
      ])
    XCTAssertEqual(RadiusNativeGroupHeaderChrome.projectMenuSectionIDs(state: state),
      ["root": "repo", "only-wt": "other"])
    let root = RadiusNativeGroupHeaderChrome(group: groups[1], collapsed: false, preview: .init(),
      projectMenuSectionID: "repo")
    XCTAssertFalse(root.showsProjectMenu)
    XCTAssertEqual(root.projectMenuLabel, "Project settings for repo")
    // A non-project group never carries a project menu.
    XCTAssertFalse(RadiusNativeGroupHeaderChrome(group: groups[3], collapsed: false, preview: .init(),
      projectMenuSectionID: "plain-section").showsProjectMenu)
  }

  func testGroupOuterEdgesAndFolderTitleAlignWithOrdinaryTabs() throws {
    for width in [180.0, 220, 248, 266, 360] {
      for projectID: String? in [nil, "project"] {
        for collapsed in [false, true] {
          for pinned in [false, true] {
            let group = RadiusNativeTabGroup(id: "g", name: "Radius", tabIds: [1],
              collapsed: collapsed, pinned: pinned, projectId: projectID)
            let state = RadiusNativeBrowserShellState(shellId: "edges", activeTabId: 1, sidebarWidth: width,
              tabs: [.init(tabId: 1, title: "New Chat", active: true), .init(tabId: 2, title: "Ordinary tab")],
              tabGroups: [group])
            let scene = RadiusSidebarSceneBuilder.build(state: state)
            let surface = try XCTUnwrap(scene.groupSurfaces.first)
            let header = try XCTUnwrap(scene.rows.first { $0.kind == .groupHeader })
            let normal = try XCTUnwrap(scene.rows.first { $0.kind == .tab && $0.groupId == nil })
            XCTAssertEqual(surface.frame.minX, normal.frame.minX)
            XCTAssertEqual(surface.frame.maxX, normal.frame.maxX, "Group and ordinary tab must share a trailing edge")
            XCTAssertEqual(header.frame.minX, surface.frame.minX)
            XCTAssertEqual(header.frame.maxX, surface.frame.maxX)
            let boxes = RadiusNativeGroupHeaderChrome(group: group, collapsed: collapsed, preview: .init())
              .geometry(in: CGRect(origin: .zero, size: header.frame.size))
            let normalChrome = RadiusTabChromeLayoutEngine.layout(bounds: CGRect(origin: .zero, size: normal.frame.size), variant: .normal)
            XCTAssertEqual(header.frame.height, 24)
            XCTAssertEqual(header.frame.minX + boxes.title.minX, normal.frame.minX + normalChrome.iconFrame.minX)
            if !collapsed {
              let child = try XCTUnwrap(scene.rows.first { $0.kind == .tab && $0.groupId == group.id })
              XCTAssertEqual(child.frame.minX, normal.frame.minX)
              XCTAssertEqual(child.frame.maxX, normal.frame.maxX)
            }
          }
        }
      }
    }
  }

  func testFaviconGridPreservesProductionDiagonalAndThreeCellRules() {
    XCTAssertEqual(RadiusNativeGroupFaviconPreview().cells, [CGRect(x: 3, y: 3, width: 16, height: 16)])
    XCTAssertEqual(RadiusNativeGroupFaviconPreview(totalCount: 2).cells, [
      CGRect(x: 0, y: 0, width: 12, height: 12), CGRect(x: 11, y: 11, width: 12, height: 12)])
    XCTAssertEqual(RadiusNativeGroupFaviconPreview(totalCount: 3).cells, [
      CGRect(x: 0, y: 0, width: 10, height: 10), CGRect(x: 12, y: 0, width: 10, height: 10),
      CGRect(x: 6, y: 12, width: 10, height: 10)])
    XCTAssertEqual(RadiusNativeGroupFaviconPreview(totalCount: 4).cells.map(\.origin), [
      CGPoint(x: 0, y: 0), CGPoint(x: 12, y: 12), CGPoint(x: 0, y: 12), CGPoint(x: 12, y: 0)])
  }

  func testFaviconOverflowRetainsOnlyFourSourcesAndPutsCountAtBottomRight() {
    let value = RadiusNativeGroupFaviconPreview(sources: ["one","two","three","four","five"], totalCount: 8)
    XCTAssertEqual(value.sources, ["one","two","three","four"])
    XCTAssertEqual(value.overflowCount, 5)
    XCTAssertEqual(value.cellCount, 4)
    XCTAssertEqual(value.cells.map(\.origin), [
      CGPoint(x: 0, y: 0), CGPoint(x: 12, y: 0), CGPoint(x: 0, y: 12), CGPoint(x: 12, y: 12)])
    XCTAssertEqual(RadiusNativeGroupFaviconPreview(totalCount: -1).totalCount, 0)
  }

  func testHoverAndDragDoNotHideKeyboardFocusedControls() {
    for rowFocus in [false, true] { for controlFocus in [false, true] {
      for hover in [false, true] { for drag in [false, true] {
        let actual = RadiusNativeGroupHeaderChrome.controlsVisible(rowFocused: rowFocus,
          controlFocused: controlFocus, hovered: hover, dragging: drag)
        XCTAssertEqual(actual, rowFocus || controlFocus || (hover && !drag))
      }}
    }}
    XCTAssertTrue(RadiusNativeGroupHeaderChrome.controlsVisible(rowFocused: false,
      controlFocused: false, hovered: true, dragging: true, sourceGroupHover: true))
    XCTAssertFalse(RadiusNativeGroupHeaderChrome.controlsVisible(rowFocused: false,
      controlFocused: false, hovered: false, dragging: true, sourceGroupHover: true))
  }

  func testAProjectMetadataChangeCannotConvertAnInFlightNewTabToClose() {
    let project = model(projectID: "project"), plain = model()
    let creation = project.activationIdentity(for: project.trailingCommand)
    XCTAssertEqual(creation, plain.activationIdentity(for: plain.trailingCommand))
    let close = plain.activationIdentity(for: .closeGroup)
    XCTAssertNotEqual(creation, close)
    var fence = RadiusNativeControlActivationFence()
    fence.begin(identity: creation)
    XCTAssertTrue(fence.permits(currentIdentity: creation, requestedIdentity: creation))
    XCTAssertFalse(fence.permits(currentIdentity: close, requestedIdentity: close))
    XCTAssertFalse(fence.permits(currentIdentity: close, requestedIdentity: creation))
    fence.finish()
    XCTAssertTrue(fence.permits(currentIdentity: close, requestedIdentity: close))
  }

  func testPressFenceRejectsReuseRemovalAndUnboundPresses() {
    let a = model(id: "group:close-group").activationIdentity(for: .toggleCollapsed)
    let b = model(id: "group").activationIdentity(for: .closeGroup)
    XCTAssertNotEqual(a, b)
    var fence = RadiusNativeControlActivationFence()
    fence.begin(identity: a)
    XCTAssertFalse(fence.permits(currentIdentity: b, requestedIdentity: b))
    XCTAssertFalse(fence.permits(currentIdentity: nil, requestedIdentity: a))
    fence.finish(); fence.begin(identity: nil)
    XCTAssertFalse(fence.permits(currentIdentity: b, requestedIdentity: b))
    fence.finish()
    XCTAssertTrue(fence.permits(currentIdentity: a, requestedIdentity: a))
  }

  func testGroupColorsUseProductionSecondaryWithoutAnExtraAlphaReduction() {
    for dark in [false, true] {
      for kind: RadiusNativeTabChromeControlKind in [.group, .groupToggle] {
        let paint = RadiusNativeTabChromeAppearance.paint(kind: kind, active: false,
          dark: dark, profileTint: .clear, hovered: false, enabled: true, reducedMotion: false)
        XCTAssertEqual(paint.foreground, .rgb255(dark ? 212 : 64, dark ? 212 : 64, dark ? 212 : 64, alpha: 0.75))
        XCTAssertEqual(paint.cornerRadius, kind == .groupToggle ? 8 : 7)
        XCTAssertEqual(paint.duration, 0.12)
        let hover = RadiusNativeTabChromeAppearance.paint(kind: kind, active: false,
          dark: dark, profileTint: .clear, hovered: true, enabled: true, reducedMotion: true)
        XCTAssertEqual(hover.foreground.alpha, 1)
        XCTAssertEqual(hover.background, dark ? .white.withAlpha(0.1) : .black.withAlpha(0.08))
        XCTAssertEqual(hover.duration, 0)
      }
    }
  }

  func testGroupContainerColorsRetainNativeDragVisibilityOwnership() {
    XCTAssertEqual(RadiusNativeGroupHeaderPalette.container(dark: false), .black.withAlpha(0.08))
    XCTAssertEqual(RadiusNativeGroupHeaderPalette.container(dark: true), .black.withAlpha(0.22))
    XCTAssertEqual(RadiusNativeGroupHeaderPalette.border(dark: false), .white.withAlpha(0.28))
    XCTAssertEqual(RadiusNativeGroupHeaderPalette.border(dark: true), .white.withAlpha(0.10))
  }

  func testCollapsedPreviewUsesNativeSlotProjectionAndSurvivesSceneAndDragCopies() throws {
    let state = RadiusNativeBrowserShellState(shellId: "owned", activeTabId: 2,
      tabs: (1...6).map { .init(tabId: $0, title: "Tab\($0)", favicons: ["icon\($0)"]) },
      tabGroups: [.init(id: "g", name: "Group", tabIds: [1,2,3,4,5], collapsed: true)],
      splitLayout: .init(slots: [.init(id: "split", root: .split(id: "split-root", axis: .horizontal,
        children: [.leaf(id: "a", tabId: 1), .leaf(id: "b", tabId: 2)], sizes: [0.5,0.5]))]))
    let prior = state
    let row = try XCTUnwrap(RadiusTabLayoutEngine.presentationItems(state: state, contentWidth: 220).first { $0.groupId == "g" })
    XCTAssertEqual(row.groupFaviconPreview.totalCount, 4)
    XCTAssertEqual(row.groupFaviconPreview.sources, ["icon1","icon3","icon4","icon5"])
    XCTAssertEqual(row.tabIds, [1,2,3,4,5])
    XCTAssertEqual(row.frame.minX + model().geometry(in: CGRect(origin: .zero, size: row.frame.size)).title.minX, 16)
    let scene = RadiusSidebarSceneBuilder.build(state: state)
    let sceneRow = try XCTUnwrap((scene.rows + scene.pinnedRows).first { $0.id == row.id })
    XCTAssertEqual(sceneRow.groupFaviconPreview, row.groupFaviconPreview)
    let drag = RadiusTabDragPresentationBuilder.make(source: sceneRow)
    XCTAssertEqual(drag.ghostItem.groupFaviconPreview, row.groupFaviconPreview)
    XCTAssertEqual(RadiusTabDragPresentationBuilder.commandSource(presentation: drag, source: sceneRow).groupFaviconPreview, row.groupFaviconPreview)
    XCTAssertEqual(state, prior)
  }

  func testUnknownClosedMembersDoNotCreatePhantomPreviewImages() throws {
    let state = RadiusNativeBrowserShellState(shellId: "owned", tabs: [.init(tabId: 2, title: "Only", favicons: ["two"])],
      tabGroups: [.init(id: "g", name: "Group", tabIds: [1,2,3], collapsed: true)])
    let row = try XCTUnwrap(RadiusTabLayoutEngine.presentationItems(state: state, contentWidth: 220).first)
    XCTAssertEqual(row.groupFaviconPreview, .init(sources: ["two"], totalCount: 1))
  }

  func testProvidedFaviconDataParsingPreservesBitmapAndSVGEncodings() {
    XCTAssertEqual(RadiusNativeGroupFaviconRasterizer.data(from: "data:image/png;base64,YQ=="), Data([97]))
    XCTAssertEqual(RadiusNativeGroupFaviconRasterizer.data(from: "data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E"), Data("<svg></svg>".utf8))
    for source in ["https://example.test/favicon.png", "file:///owned/icon.png", "data:,", "data:image/png;base64,not-base64"] {
      XCTAssertNil(RadiusNativeGroupFaviconRasterizer.data(from: source))
    }
  }

  func testFaviconPayloadAndPixelBuffersHaveExplicitCapacityBounds() {
    XCTAssertNil(RadiusNativeGroupFaviconRasterizer.data(from: "data:," + String(repeating: "a", count: 2*1024*1024)))
    XCTAssertNil(RadiusNativeGroupFaviconRasterizer.data(from: "data:," + String(repeating: "a", count: 1024*1024+1)))
    for width in [-1, 0, 129, Int.max] {
      XCTAssertNil(RadiusNativeGroupFaviconPixels(width: width, rgba: Data()).makeImage())
    }
    XCTAssertNil(RadiusNativeGroupFaviconPixels(width: 2, rgba: Data([0,0,0,0])).makeImage())
  }

  func testDecodedPixelHandoffUsesSRGBWithoutAnImageCodecOnTheUIThread() throws {
    let image = try XCTUnwrap(RadiusNativeGroupFaviconPixels(width: 1, rgba: Data([255,0,0,255])).makeImage())
    XCTAssertEqual(image.width, 1)
    XCTAssertEqual(image.height, 1)
    XCTAssertEqual(image.bitsPerPixel, 32)
    XCTAssertEqual(image.bytesPerRow, 4)
    XCTAssertEqual(image.colorSpace?.name, CGColorSpace.sRGB)
    XCTAssertEqual(image.alphaInfo, .premultipliedLast)
  }
}
