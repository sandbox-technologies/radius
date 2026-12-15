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

  func testBrowserSidebarShowsPlaceholderBetweenProjectsAndTabs() throws {
    let scene = RadiusSidebarSceneBuilder.build(state: state(), style: .sidebarBrowser)
    let empty = try XCTUnwrap(scene.chromeItems.first { $0.kind == .projectsEmpty })
    let boundary = try XCTUnwrap(scene.chromeItems.first { $0.kind == .projectsBoundary })
    XCTAssertEqual(empty.title, "Add a project")
    XCTAssertEqual(empty.frame.minY, CGFloat(RadiusNativeTabMetrics.radiusDefaults.projectsHeaderHeight))
    XCTAssertEqual(empty.frame.height, RadiusNativeTabMetrics.radiusDefaults.projectsEmptyRowHeight)
    XCTAssertGreaterThanOrEqual(boundary.frame.minY, empty.frame.maxY)
    XCTAssertEqual(scene.chromeItems.filter { $0.kind == .projectsEmpty }.count, 1)
    XCTAssertEqual(scene.rows.flatMap(\.tabIds), [1])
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
        XCTAssertEqual(placeholders().count, hasProject ? 0 : 1)
        if !hasProject {
          let placeholder = try XCTUnwrap(placeholders().first)
          XCTAssertFalse(placeholder.isHiddenOrHasHiddenAncestor)
          XCTAssertTrue(placeholder.acceptsFirstResponder)
          XCTAssertTrue(placeholder.hitTest(.init(x: placeholder.frame.midX, y: placeholder.frame.midY)) === placeholder)
        }
        XCTAssertTrue(window.firstResponder === responder)
      }
      XCTAssertFalse(window.isVisible, "Never show the fixture on the user's desktop")
    }
  }

  func testEmptyButtonUsesExistingAddProjectCommandAndPreventsDuplicateRequests() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 600),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let source = try XCTUnwrap(window.contentView)
    let suite = "RadiusAddProject.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let state = state()
    var intents: [[String: Any]] = []
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { intents.append($0) }, sidebarPreferenceStore: .init(defaults: defaults))
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    source.layoutSubtreeIfNeeded()
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    let button = try XCTUnwrap(descendants(source).compactMap { $0 as? RadiusNativeAddProjectButton }.first)
    let frame = button.frame
    for (index, status) in [RadiusNativeCommandStatus.accepted, .failed, .rejected, .accepted].enumerated() {
      XCTAssertTrue(button.isEnabled)
      switch index {
      case 0: button.performClick(nil)
      case 1: XCTAssertTrue(button.accessibilityPerformPress())
      case 2:
        XCTAssertTrue(window.makeFirstResponder(button))
        let event = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero,
          modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil,
          characters: " ", charactersIgnoringModifiers: " ", isARepeat: false, keyCode: 49))
        button.keyDown(with: event)
      default: button.performClick(nil)
      }
      let command = try XCTUnwrap(intents.last { $0["action"] as? String == "add-project" })
      let commandID = try XCTUnwrap(command["commandId"] as? String)
      XCTAssertFalse(button.isEnabled)
      XCTAssertFalse(button.accessibilityPerformPress())
      button.performClick(nil)
      XCTAssertEqual(intents.filter { $0["action"] as? String == "add-project" }.count, index + 1)
      XCTAssertEqual(button.frame, frame, "Pending state does not shift the row or text")
      XCTAssertTrue(controller.acknowledge(commandResult: .init(shellId: state.shellId,
        commandId: commandID, sourceRevision: state.revision,
        sourceNativeRevision: state.nativeRevision, sourceNativeLayoutRevision: state.nativeLayoutRevision,
        status: status, acceptedRevision: state.nativeRevision, acceptedLayoutRevision: state.nativeLayoutRevision, message: nil)))
      XCTAssertTrue(button.isEnabled)
    }
    XCTAssertFalse(window.isVisible)
  }

  func testButtonGeometryPaintFocusAndFullHitAreaAcrossSidebarSizes() throws {
    for dark in [false, true] {
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 450, height: 140),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
      let host = try XCTUnwrap(window.contentView)
      host.wantsLayer = true
      host.layer?.backgroundColor = (dark
        ? NSColor(srgbRed: 0.22, green: 0.21, blue: 0.26, alpha: 1)
        : NSColor(srgbRed: 0.84, green: 0.83, blue: 0.88, alpha: 1)).cgColor
      let button = RadiusNativeAddProjectButton()
      host.addSubview(button)
      button.update(dark: dark, surface: .placeholder)
      let enter = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero,
        modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil,
        eventNumber: 1, trackingNumber: 1, userData: nil))
      for sidebarWidth in [180.0, 290.0, 360.0] {
        button.frame = .init(x: 8, y: 20, width: sidebarWidth - 10,
          height: RadiusNativeTabMetrics.radiusDefaults.projectsEmptyRowHeight)
        host.layoutSubtreeIfNeeded()
        let icon = button.projectIcon, title = button.projectTitle
        XCTAssertEqual(icon.frame.size, CGSize(width: 28, height: 28))
        XCTAssertEqual(icon.frame.midX, button.bounds.midX, accuracy: 0.5)
        XCTAssertEqual(title.frame.midX, button.bounds.midX, accuracy: 0.5)
        XCTAssertEqual(title.frame.minY - icon.frame.maxY, 8)
        XCTAssertEqual(icon.frame.minY, button.bounds.maxY - title.frame.maxY)
        XCTAssertEqual(title.lineHeight, 18)
        XCTAssertEqual(title.frame.height, title.lineHeight)
        XCTAssertEqual(title.font.pointSize, 13)
        XCTAssertLessThanOrEqual(ceil((title.stringValue as NSString).size(withAttributes: [.font: title.font]).width), title.frame.width)
        XCTAssertNotNil(icon.image)
        XCTAssertEqual(title.lineBreakMode, .byTruncatingTail)
        let insets = button.alignmentRectInsets
        XCTAssertEqual([insets.top, insets.left, insets.bottom, insets.right], [0, 0, 0, 0])
        for x in [button.frame.minX + 0.5, button.frame.midX, button.frame.maxX - 0.5] {
          XCTAssertTrue(host.hitTest(.init(x: x, y: button.frame.midY)) === button)
        }
        let frame = button.frame, iconFrame = icon.frame, titleFrame = title.frame
        button.mouseExited(with: enter)
        let idle = button.layer?.backgroundColor
        let idleText = title.textColor
        button.mouseEntered(with: enter)
        XCTAssertNotEqual(button.layer?.backgroundColor, idle)
        XCTAssertNotEqual(title.textColor, idleText)
        XCTAssertEqual(button.layer?.animation(forKey: "placeholder-hover")?.duration,
          RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000)
        button.interactionReducedMotion = true
        XCTAssertNil(button.layer?.animation(forKey: "placeholder-hover"))
        button.highlight(true)
        let pressed = button.layer?.backgroundColor
        button.highlight(false)
        XCTAssertNotEqual(pressed, button.layer?.backgroundColor)
        button.mouseExited(with: enter)
        XCTAssertTrue(window.makeFirstResponder(button))
        XCTAssertEqual(button.layer?.borderWidth, 1)
        XCTAssertTrue(window.makeFirstResponder(nil))
        XCTAssertEqual(button.layer?.borderWidth, 0)
        button.isEnabled = false
        button.mouseEntered(with: enter)
        XCTAssertEqual(button.layer?.backgroundColor, idle)
        XCTAssertFalse(button.acceptsFirstResponder)
        button.isEnabled = true
        XCTAssertEqual(button.frame, frame)
        XCTAssertEqual(icon.frame, iconFrame)
        XCTAssertEqual(title.frame, titleFrame)
        if let directory = ProcessInfo.processInfo.environment["RADIUS_ADD_PROJECT_IMAGES"] {
          try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
          for hovered in [false, true] {
            if hovered { button.mouseEntered(with: enter) } else { button.mouseExited(with: enter) }
            let rect = button.frame.insetBy(dx: -8, dy: -8)
            let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: rect))
            host.cacheDisplay(in: rect, to: bitmap)
            try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to:
              URL(fileURLWithPath: directory).appendingPathComponent("add-project-\(dark ? "dark" : "light")-\(Int(sidebarWidth))-\(hovered ? "hover" : "idle").png"))
          }
        }
        button.interactionReducedMotion = false
      }
      XCTAssertFalse(window.isVisible)
    }
  }
}
