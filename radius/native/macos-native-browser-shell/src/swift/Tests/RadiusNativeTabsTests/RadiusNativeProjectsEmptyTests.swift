import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeProjectsEmptyTests: XCTestCase {
  private func state(project: Bool = false, collapsed: Bool = false, sectionCollapsed: Bool = false, dark: Bool = false) -> RadiusNativeBrowserShellState {
    .init(shellId: "projects-empty-test", dark: dark, activeTabId: 1, sidebarWidth: 300,
      projectsCollapsed: collapsed,
      tabs: [.init(tabId: 1, title: "Example", active: true)],
      tabGroups: project ? [.init(id: "project", name: "Project", tabIds: [],
        pinned: true, kind: "project-chat", managed: true, projectId: "project")] : [],
      tabSections: project ? [.init(id: "section", title: "Project", groupIds: ["project"],
        collapsed: sectionCollapsed)] : [])
  }

  func testEmptyProjectSectionLeavesNoPlaceholderOrGap() {
    let scene = RadiusSidebarSceneBuilder.build(state: state(), style: .sidebarBrowser)
    XCTAssertFalse(scene.chromeItems.contains { $0.kind == .projectsEmpty || $0.kind == .projectsBoundary })
    XCTAssertEqual(scene.chromeItems.first?.kind, .tabsHeader)
    XCTAssertEqual(scene.chromeItems.first?.frame.minY, 0)
  }

  func testLegacyCollapsedProjectsRemainReachableWithoutTheHeader() {
    for hasProject in [true, false] {
      let expanded = RadiusSidebarSceneBuilder.build(state: state(project: hasProject), style: .sidebarBrowser)
      let collapsed = RadiusSidebarSceneBuilder.build(state: state(project: hasProject, collapsed: true), style: .sidebarBrowser)
      XCTAssertEqual(expanded, collapsed)
    }
  }

  func testAnEmptyOrCollapsedProjectIsNotAnEmptyProjectsSection() {
    for collapsed in [false, true] {
      let scene = RadiusSidebarSceneBuilder.build(state: state(project: true, sectionCollapsed: collapsed), style: .sidebarBrowser)
      XCTAssertFalse(scene.chromeItems.contains { $0.kind == .projectsEmpty })
      XCTAssertEqual(scene.rows.filter { $0.kind == .groupHeader }.count, 1)
    }
  }

  func testNativePlaceholderFollowsProjectCreationRemovalAndDisclosureWithoutTakingFocus() throws {
    for dark in [false, true] {
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 600),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let canvas = try XCTUnwrap(window.contentView)
      canvas.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
      let source = NSView(frame: canvas.bounds)
      canvas.addSubview(source)
      let suite = "RadiusProjectsEmpty.\(UUID().uuidString)"
      let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
      defer { defaults.removePersistentDomain(forName: suite) }
      let controller = RadiusNativeBrowserShellController(sourceView: source, state: state(dark: dark),
        intentHandler: { _ in }, geometryHandler: { _ in }, sidebarPreferenceStore: .init(defaults: defaults))
      XCTAssertTrue(controller.attach())
      defer { controller.detach() }
      controller.debugSetReducedMotion(true)
      let responder = window.firstResponder
      func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
      func placeholders() -> [NSView] { descendants(canvas).filter { $0.accessibilityLabel() == "Add a project" && $0.accessibilityRole() == .button } }
      for hasProject in [false, true, false] {
        controller.update(state: state(project: hasProject, dark: dark), animated: false)
        canvas.layoutSubtreeIfNeeded()
        XCTAssertTrue(placeholders().isEmpty)
        XCTAssertTrue(window.firstResponder === responder)
      }
      XCTAssertFalse(window.isVisible, "Never show the fixture on the user's desktop")
    }
  }

}
