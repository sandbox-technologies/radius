import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSidebarTooltipTraversalTests: XCTestCase {
  private final class CountingButton: NSButton {
    var labelReads = 0
    override func accessibilityLabel() -> String? {
      labelReads += 1
      return super.accessibilityLabel()
    }
  }

  func testOverlappingAndRepeatedRootsVisitEachButtonOnce() {
    let sidebar = NSView(), page = NSView(), navigation = NSView()
    let close = CountingButton(), reload = CountingButton()
    close.setAccessibilityLabel("Close Tab")
    reload.setAccessibilityLabel("Reload")
    sidebar.addSubview(page); page.addSubview(close); navigation.addSubview(reload)
    for roots in [[navigation, sidebar, page], [page, sidebar, navigation, sidebar]] {
      close.labelReads = 0; reload.labelReads = 0
      RadiusNativeSidebarTooltips.update(in: roots)
      XCTAssertEqual(close.labelReads, 1)
      XCTAssertEqual(reload.labelReads, 1)
      XCTAssertEqual(RadiusNativeTooltip.content(for: close)?.title, "Close Tab")
      XCTAssertEqual(RadiusNativeTooltip.content(for: reload)?.title, "Reload")
    }
  }

  func testReparentedSpacePageStillRefreshesAndKeepsExplicitShortcuts() {
    let sidebar = NSView(), page = NSView(), transitionHost = NSView()
    let action = CountingButton(), explicit = NSButton()
    action.setAccessibilityLabel("Reload")
    explicit.setAccessibilityLabel("Work")
    RadiusNativeTooltip.install(on: explicit, title: "Work", shortcut: "⌃2")
    sidebar.addSubview(page); page.addSubview(action); page.addSubview(explicit)
    RadiusNativeSidebarTooltips.update(in: [sidebar, page])
    // A Space transition reparents the live page outside the sidebar tree.
    transitionHost.addSubview(page)
    action.setAccessibilityLabel("Stop"); action.labelReads = 0
    RadiusNativeSidebarTooltips.update(in: [sidebar, page])
    XCTAssertEqual(action.labelReads, 1)
    XCTAssertEqual(RadiusNativeTooltip.content(for: action)?.title, "Stop")
    XCTAssertEqual(RadiusNativeTooltip.content(for: explicit)?.shortcut, "⌃2")
    sidebar.addSubview(page)
    action.setAccessibilityLabel("Reload"); action.labelReads = 0
    RadiusNativeSidebarTooltips.update(in: [sidebar, page])
    XCTAssertEqual(action.labelReads, 1)
    XCTAssertEqual(RadiusNativeTooltip.content(for: action)?.title, "Reload")
  }

  func testNewTabSubtreeExclusionWinsRegardlessOfRootOrder() {
    let newTab = NSButton(), child = NSButton()
    newTab.setAccessibilityLabel(" New tab \n")
    child.setAccessibilityLabel("Child action")
    newTab.addSubview(child)
    for roots in [[newTab, child], [child, newTab]] {
      RadiusNativeTooltip.install(on: child, title: "Stale")
      RadiusNativeSidebarTooltips.update(in: roots)
      XCTAssertNil(RadiusNativeTooltip.content(for: child))
      XCTAssertEqual(child.accessibilityLabel(), "Child action")
    }
    RadiusNativeSidebarTooltips.update(in: [NSView]())
  }

  func testDecorativeViewsDoNotReadUnsupportedLabelsButKeepExplicitTooltips() {
    final class DecorativeView: NSView {
      var labelReads = 0
      override func accessibilityLabel() -> String? {
        labelReads += 1
        return nil
      }
    }
    let root = DecorativeView(), decoration = DecorativeView(), button = CountingButton()
    button.setAccessibilityLabel("Close Tab")
    root.addSubview(decoration); decoration.addSubview(button)
    decoration.toolTip = "Explicit explanation"
    root.labelReads = 0; decoration.labelReads = 0; button.labelReads = 0
    RadiusNativeSidebarTooltips.update(in: root)
    XCTAssertEqual(root.labelReads, 0)
    XCTAssertEqual(decoration.labelReads, 0)
    XCTAssertEqual(button.labelReads, 1)
    XCTAssertEqual(RadiusNativeTooltip.content(for: decoration)?.title, "Explicit explanation")
    XCTAssertEqual(RadiusNativeTooltip.content(for: button)?.title, "Close Tab")
    XCTAssertNil(RadiusNativeTooltip.content(for: root))
  }

  func testCustomAccessibilityButtonsRefreshWithoutBecomingNSButtons() {
    let button = NSView()
    button.setAccessibilityElement(true)
    button.setAccessibilityRole(.button)
    button.setAccessibilityLabel("Reload")
    RadiusNativeSidebarTooltips.update(in: button)
    XCTAssertEqual(RadiusNativeTooltip.content(for: button)?.title, "Reload")
    button.setAccessibilityLabel("Stop")
    RadiusNativeSidebarTooltips.update(in: button)
    XCTAssertEqual(RadiusNativeTooltip.content(for: button)?.title, "Stop")
    XCTAssertEqual(button.accessibilityLabel(), "Stop")
    XCTAssertEqual(button.accessibilityRole(), .button)
  }
}
