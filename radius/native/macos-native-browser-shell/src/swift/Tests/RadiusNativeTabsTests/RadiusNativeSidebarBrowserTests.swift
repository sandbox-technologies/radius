import AppKit
import QuartzCore
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSidebarBrowserTests: XCTestCase {
  private final class PointerWindow: NSWindow {
    var testPointer: NSPoint?
    override var mouseLocationOutsideOfEventStream: NSPoint {
      testPointer ?? super.mouseLocationOutsideOfEventStream
    }
  }

  private final class Canvas: NSView {
    var dark = false
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
      NSColor(calibratedWhite: dark ? 0.12 : 0.96, alpha: 1).setFill(); bounds.fill()
      NSColor(calibratedWhite: dark ? 0.22 : 0.88, alpha: 1).setFill()
      CGRect(x: 0, y: 0, width: 290, height: bounds.height).fill()
      let title = "Example page — full-height content"
      title.draw(at: CGPoint(x: 350, y: 45), withAttributes: [.font: NSFont.systemFont(ofSize: 21),
        .foregroundColor: dark ? NSColor.white : NSColor.labelColor])
    }
  }
  private func withController(dark: Bool = false, sidebarWidth: Double = 290, pagePopup: Bool = false, chat: Bool = false, webURL: String = "https://example.test/",
    onIntent: @escaping ([String: Any]) -> Void = { _ in },
    _ body: (RadiusNativeBrowserShellController, Canvas, PointerWindow, () -> RadiusNativeBrowserGeometry?) throws -> Void) throws {
    let window = PointerWindow(contentRect: .init(x: 0, y: 0, width: 1200, height: 760),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let canvas = Canvas(frame: .init(x: 0, y: 0, width: 1200, height: 760)); canvas.dark = dark
    window.contentView = canvas
    let source = NSView(frame: canvas.bounds); canvas.addSubview(source)
    let suite = "SidebarBrowserTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let state = RadiusNativeBrowserShellState(revision: 1, nativeLayoutRevision: 3,
      shellId: "sidebar-browser-test", dark: dark, pagePopup: pagePopup, activeTabId: 11, sidebarWidth: sidebarWidth,
      singlePaneLayout: .init(enabled: true, targetWebContentsId: 11, bookmarksVisible: true,
        extensionToolbarVisible: true, extensionActions: [.init(extensionId: "owned-extension", title: "Test Extension")],
         bookmarkActionVisible: true, siteMenuVisible: true),
      addressBarPresentation: .init(tabId: 11, url: "https://example.test/"),
      nativeSplitControlEnabled: !pagePopup,
      tabs: [.init(tabId: 11, title: chat ? "New Chat" : "Example",
        url: chat ? "radius://newtab/" : webURL, active: true, isChatPane: chat, chatInspectorAvailable: chat),
        .init(tabId: 12, title: "Documentation", url: "https://docs.example.test/")],
      splitLayout: .init(slots: [.init(id: "one", root: .leaf(id: "cell", tabId: 11))], activeSlotId: "one"))
    var geometry: RadiusNativeBrowserGeometry?
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { onIntent($0) }, geometryHandler: { geometry = $0 },
      sidebarPreferenceStore: .init(defaults: defaults))
    if window.screen == nil { controller.debugSetReducedMotion(true) }
    XCTAssertTrue(controller.attach()); defer { controller.detach() }
    canvas.layoutSubtreeIfNeeded()
    try body(controller, canvas, window, { geometry })
    XCTAssertFalse(window.isVisible, "Fixture never paints on the user's desktop")
  }

  func testCompactPopupKeepsNativeOriginAndContentWithoutSidebar() throws {
    for dark in [false, true] {
      try withController(dark: dark, pagePopup: true) { controller, canvas, _, readGeometry in
        let geometry = try XCTUnwrap(readGeometry())
        XCTAssertEqual(geometry.browserCardFrame?.x, 0)
        XCTAssertEqual(geometry.browserCardFrame?.y, 0)
        XCTAssertEqual(geometry.browserCardFrame?.width, canvas.bounds.width)
        XCTAssertEqual(geometry.browserCardFrame?.height, canvas.bounds.height)
        XCTAssertEqual(geometry.viewportRect?.x, 0)
        XCTAssertEqual(geometry.viewportRect?.y, 34)
        XCTAssertEqual(geometry.viewportRect?.width, canvas.bounds.width)
        let address = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.address" })
        XCTAssertFalse(address.isHiddenOrHasHiddenAncestor)
        for id in ["navigate-back", "navigate-forward", "reload", "bookmark", "split"] {
          XCTAssertFalse(descendants(canvas).contains {
            $0.accessibilityIdentifier() == "radius.toolbar.\(id)" && !$0.isHiddenOrHasHiddenAncestor
          }, "Popup must not expose browser-only \(id)")
        }
        let site = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.site-settings" })
        XCTAssertFalse(site.isHiddenOrHasHiddenAncestor)
        XCTAssertEqual(site.layer?.opacity ?? 1, 1)
        XCTAssertEqual(site.convert(site.bounds, to: canvas).minX, 7, accuracy: 0.01)
        let siteOwner = try XCTUnwrap(site.superview as? RadiusNativeSiteControlView)
        var presses = 0
        siteOwner.onOpenMenu = { anchor in
          presses += 1
          XCTAssertTrue(anchor === site)
        }
        siteOwner.debugPerformOpenMenu()
        XCTAssertEqual(presses, 1, "The leading icon must retain native button dispatch")
        let glass = try XCTUnwrap(descendants(canvas).first { $0.identifier?.rawValue == "radius.toolbar.url-glass" })
        XCTAssertEqual(glass.layer?.opacity, 0, "Popup origin is flat, not a browser glass pill")
        XCTAssertEqual(controller.state.addressBarPresentation.url, "https://example.test/")
        XCTAssertTrue(controller.state.pagePopup)
        XCTAssertFalse(controller.state.nativeSplitControlEnabled)
        XCTAssertFalse(descendants(canvas).contains { $0 is RadiusNativePaneBackingView })
        try image(canvas, name: dark ? "compact-popup-dark" : "compact-popup")
      }
    }
  }

  func testStandaloneChatHeaderReservesSpaceAndTargetsItsTab() throws {
    for action in [RadiusNativeSplitTitleHeader.Action.sideways, .down, .close] {
      var intents: [[String: Any]] = []
      try withController(chat: true, onIntent: { intents.append($0) }) { controller, _, _, readGeometry in
        let header = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 11))
        let geometry = try XCTUnwrap(readGeometry())
        XCTAssertEqual(header.titleLabel.stringValue, "New Chat")
        XCTAssertFalse(header.isHiddenOrHasHiddenAncestor)
        XCTAssertEqual(header.closeButton.accessibilityLabel(), "Close Tab")
        XCTAssertEqual(geometry.viewportRect?.y, header.frame.maxY)
        XCTAssertTrue(geometry.splitViewports.isEmpty)
        XCTAssertTrue(header.perform(action))
        XCTAssertEqual(intents.last?["tabId"] as? Int, 11)
        XCTAssertNil(intents.last?["cellId"] as? String)
        if action == .close {
          XCTAssertEqual(intents.last?["action"] as? String, "close-tab")
        } else {
          XCTAssertEqual(intents.last?["command"] as? String, action == .down ? "add-down-split" : "add-right-split")
          XCTAssertEqual(intents.last?["chatCompanion"] as? Bool, true)
        }
      }
    }
  }

  func testSinglePageSidebarHasNoURLField() throws {
    try withController { controller, canvas, _, readGeometry in
      let geometry = try XCTUnwrap(readGeometry())
      let header = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 11))
      XCTAssertTrue(header.titleLabel.isHidden)
      XCTAssertEqual(header.titleDragRect.midX, header.favicon.frame.midX)
      XCTAssertLessThan(header.titleDragRect.maxX, header.searchButton.frame.minX)
      XCTAssertEqual(geometry.toolbarFrame?.cgRect, header.frame)
      XCTAssertEqual(controller.debugSplitTitleHeaderCount, 1)
      XCTAssertNil(geometry.bookmarksFrame)
      XCTAssertEqual(geometry.viewportRect?.y, header.frame.maxY)
      XCTAssertEqual(geometry.viewportRect?.width, geometry.browserCardFrame?.width)
      XCTAssertFalse(descendants(canvas).contains {
        $0.accessibilityIdentifier() == "radius.toolbar.address" && !$0.isHiddenOrHasHiddenAncestor
      })
      XCTAssertFalse(descendants(canvas).contains { $0.accessibilityIdentifier() == "radius.sidebar.copy-link" })
      XCTAssertEqual(controller.debugSidebarPageActionPresentation?.extensionActions.count, 1)
      try image(canvas, name: "single-page")
    }
  }

  func testEmptyFavoritesHaveNeitherHintNorReservedSpace() throws {
    try withController { controller, canvas, _, _ in
      let views = descendants(canvas)
      XCTAssertFalse(views.contains { $0.accessibilityLabel()?.contains("Drag a tab here to pin") == true })
      XCTAssertFalse(views.compactMap { $0 as? NSTextField }.contains { $0.stringValue == "Drag to add Favorites" })
      let scene = RadiusSidebarSceneBuilder.build(state: controller.state, style: .sidebarBrowser)
      XCTAssertTrue(scene.pinnedRows.isEmpty)
      XCTAssertEqual(scene.projectsHeaderTop, RadiusNativeSidebarBrowserGeometry.headerHeight + 4)
    }
  }

  func testSidebarOmitsProjectsHeader() throws {
    try withController { _, canvas, _, _ in
      let ids = descendants(canvas).compactMap { $0.accessibilityIdentifier() }
      XCTAssertFalse(ids.contains("radius.native-shell.projects-toggle"))
      XCTAssertFalse(ids.contains("radius.native-shell.add-project"))
    }
  }

  func testCenteredPalettePointerHitsActionsThroughTheWholeShell() throws {
    for (action, commandHeld) in [
      ("new-terminal", false), ("new-chat", false),
      ("new-terminal", true), ("new-chat", true),
    ] {
      try withController { controller, canvas, window, readGeometry in
        let page = NSView(frame: try XCTUnwrap(readGeometry()?.viewportRect).cgRect)
        page.wantsLayer = true
        page.layer?.zPosition = 1000
        canvas.addSubview(page, positioned: .above, relativeTo: nil)
        let higherOverlay = NSView(frame: .zero)
        higherOverlay.wantsLayer = true
        higherOverlay.layer?.zPosition = 3000
        canvas.addSubview(higherOverlay, positioned: .above, relativeTo: nil)
        var responses: [RadiusNativeOmniboxResponse] = []
        XCTAssertTrue(controller.showOmnibox(
          request: .init(promptId: "action", targetTabId: 11,
            sourceNativeLayoutRevision: 3, anchorRect: .init(x: 0, y: 0, width: 1, height: 1),
            initialValue: "", suggestions: [
              .init(id: "terminal", title: "New Terminal", paletteAction: "new-terminal", type: "radius-action"),
              .init(id: "chat", title: "New Chat", paletteAction: "new-chat", type: "radius-action"),
            ]), inputHandler: { _ in }, resolveHandler: { responses.append($0) }))
        canvas.layoutSubtreeIfNeeded()
        let id = action == "new-terminal" ? "terminal" : "chat"
        let row = try XCTUnwrap(descendants(canvas).first {
          $0.accessibilityIdentifier() == "radius.omnibar.suggestion.\(id)"
        })
        let point = row.convert(CGPoint(x: row.bounds.midX, y: row.bounds.midY), to: canvas)
        XCTAssertTrue(canvas.hitTest(canvas.convert(point, to: canvas.superview)) === row)
        // Match ContentView's native-view sync, which brings the guest to the
        // last NSView sibling while leaving its painted z-position at 1000.
        canvas.addSubview(page, positioned: .above, relativeTo: nil)
        XCTAssertTrue(canvas.hitTest(canvas.convert(point, to: canvas.superview)) === page,
          "Fixture must reproduce the visible-but-unclickable palette")
        let event = try XCTUnwrap(NSEvent.mouseEvent(
          with: .leftMouseDown, location: canvas.convert(point, to: nil),
          modifierFlags: commandHeld ? [.command] : [],
          timestamp: 1, windowNumber: window.windowNumber, context: nil,
          eventNumber: 1, clickCount: 1, pressure: 1))
        let editor = try XCTUnwrap(descendants(canvas).compactMap {
          $0 as? RadiusNativeOmniboxEditorView
        }.first)
        XCTAssertTrue(event.window === window, "Synthetic event must belong to the unshown test window")
        XCTAssertTrue(editor.preparePointerEventForDispatch(event) === event)
        let hit = canvas.hitTest(canvas.convert(point, to: canvas.superview))
        XCTAssertTrue(hit === row, "Expected action row; got \(String(describing: hit))")
        XCTAssertTrue(canvas.subviews.last === higherOverlay, "Do not cover higher native dialogs")
        hit?.mouseDown(with: event)
        XCTAssertEqual(responses.count, 1)
        XCTAssertEqual(responses.first?.selectedSuggestion?.id, id)
        XCTAssertEqual(responses.first?.commandHeld, commandHeld ? true : nil)
      }
    }
  }

  func testCenteredEditorOwnsInputAndPreservesSessionDuringResize() throws {
    for dark in [false, true] {
      try withController(dark: dark) { controller, canvas, _, _ in
        var responses: [RadiusNativeOmniboxResponse] = []
        XCTAssertTrue(controller.showOmnibox(request: .init(promptId: "centered", targetTabId: 11,
          targetCellId: nil, sourceNativeLayoutRevision: 3, anchorRect: .init(x: 0, y: 0, width: 1, height: 1),
          initialValue: "", placeholder: "Search or Enter URL…"), inputHandler: { _ in }, resolveHandler: { responses.append($0) }))
        let suggestions = ["Example", "Documentation", "Bookmarks", "Extensions", "Help"].enumerated().map {
          RadiusNativeOmniboxSuggestion(id: "row-\($0.offset)", title: $0.element,
            url: "https://example.test/\($0.offset)")
        }
        XCTAssertTrue(controller.updateOmnibox(.init(suggestions: suggestions, selection: .init(line: 0, matchId: "row-0"), resultSeq: 1, sessionId: "owned-zero-prefix")))
        canvas.layoutSubtreeIfNeeded()
        let before = controller.omniboxDiagnosticsForTest()
        XCTAssertEqual(before.editorFrame.width, 720)
        XCTAssertEqual(before.editorFrame.x, 240)
        XCTAssertEqual(before.editorFrame.y, 224)
        // Five 38pt rows plus the explicit 24pt Pages heading and palette chrome.
        XCTAssertEqual(before.editorFrame.height, 324)
        try image(canvas, name: dark ? "centered-dark" : "centered-light")
        XCTAssertTrue(controller.replaceOmniboxTextForTest(promptId: "centered", value: "typed value"))
        canvas.frame.size.width = 1000
        canvas.subviews.first?.frame = canvas.bounds
        canvas.layoutSubtreeIfNeeded()
        let resized = controller.omniboxDiagnosticsForTest()
        XCTAssertTrue(resized.active)
        XCTAssertEqual(resized.value, "typed value")
        XCTAssertEqual(resized.editorFrame.x + resized.editorFrame.width / 2, 500)
        let address = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.address" })
        XCTAssertTrue(address.isHiddenOrHasHiddenAncestor)
        XCTAssertFalse(controller.debugSiteControlIsHidden, "Page actions stay present behind centered search")
        XCTAssertTrue(controller.hideOmnibox(promptId: "centered"))
        XCTAssertEqual(responses.count, 1)
      }
    }
  }

  func testGeometryBoundsAcrossSidebarAndWindowSizes() throws {
    for width in [CGFloat(180), 220, 290, 360] {
      let address = RadiusNativeSidebarBrowserGeometry.address(sidebarWidth: width)
      let navigation = RadiusNativeSidebarBrowserGeometry.navigation(sidebarWidth: width)
      XCTAssertEqual(navigation.minX, address.minX)
      XCTAssertEqual(navigation.maxX, address.maxX)
      XCTAssertEqual(navigation.midY, 24)
      XCTAssertEqual(navigation.height, 32)
      XCTAssertEqual(address.minY - navigation.maxY, 6)
      let chrome = RadiusNativeSidebarBrowserGeometry.toolbar(sidebarWidth: width)
      let metrics = RadiusNativeTabMetrics.radiusDefaults
      XCTAssertEqual(address.minX, CGFloat(metrics.normalLeftInset))
      XCTAssertEqual(width - address.maxX, CGFloat(metrics.normalRightInset))
      XCTAssertTrue(address.contains(try XCTUnwrap(chrome.siteControlFrame)))
      for windowWidth in [CGFloat(640), 1200, 1900] {
        let bounds = CGRect(x: 0, y: 0, width: windowWidth, height: 760)
        let search = RadiusNativeSidebarBrowserGeometry.searchAnchor(in: bounds)
        XCTAssertTrue(bounds.contains(search)); XCTAssertEqual(search.midX, bounds.midX)
      }
    }
  }

  func testTopControlsOwnTheirFullSidebarTargets() throws {
    for dark in [false, true] {
      try withController(dark: dark) { controller, canvas, window, _ in
        let root = try XCTUnwrap(descendants(canvas).first {
          $0.accessibilityIdentifier() == "radius.native-shell.root"
        })
        for id in ["toggle-sidebar", "navigate-back", "navigate-forward", "reload", "notifications"] {
          let button = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.toolbar.\(id)"
          } as? NSButton)
          let frame = button.convert(button.bounds, to: canvas)
          XCTAssertEqual(frame.minY, 8, id)
          XCTAssertEqual(frame.height, 32, id)
          XCTAssertEqual(frame.width, 28, id)
          XCTAssertEqual((button as? RadiusNativeNavigationButton)?.visualFrame.size, CGSize(width: 28, height: 28))
          for x in [frame.minX + 1, frame.midX, frame.maxX - 1] {
            for y in [frame.minY + 1, frame.midY, frame.maxY - 1] {
              XCTAssertTrue(root.hitTest(CGPoint(x: x, y: y)) === button, id)
            }
          }
          let hover = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered,
            location: button.convert(CGPoint(x: 14, y: 14), to: nil), modifierFlags: [],
            timestamp: 1, windowNumber: window.windowNumber, context: nil,
            eventNumber: 1, trackingNumber: 1, userData: nil))
          button.mouseEntered(with: hover)
          XCTAssertEqual(button.convert(button.bounds, to: canvas), frame)
          button.mouseExited(with: hover)
          XCTAssertEqual(button.convert(button.bounds, to: canvas), frame)
        }
        XCTAssertEqual(controller.debugSidebarAddressFrame, CGRect(x: 8, y: 46, width: 280, height: 36))
        try image(canvas, name: dark ? "top-controls-dark" : "top-controls-light")
      }
    }
  }

  func testStandaloneChatHeaderOwnsTheChatDetailsButton() throws {
    var intents: [[String: Any]] = []
    try withController(chat: true, onIntent: { intents.append($0) }) { controller, _, _, _ in
      let header = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 11))
      XCTAssertFalse(header.inspectorToggleButton.isHiddenOrHasHiddenAncestor)
      header.inspectorToggleButton.performClick(nil)
      XCTAssertEqual(intents.last?["command"] as? String, "open-chat-inspector")
      XCTAssertEqual(intents.last?["tabId"] as? Int, 11)
    }
  }

  func testWebPagesShowSiteSettingsInTheRightOfThePaneHeader() throws {
    for url in ["https://example.test/article", "http://localhost:5173/", "https://www.google.com/search?q=radius"] {
      try withController(webURL: url) { _, canvas, _, _ in
        let site = try XCTUnwrap(descendants(canvas).first {
          $0.accessibilityIdentifier() == "radius.toolbar.site-settings.cell" && !$0.isHiddenOrHasHiddenAncestor
        })
        let header = try XCTUnwrap(site.superview?.superview as? RadiusNativeSplitTitleHeader)
        XCTAssertGreaterThan(site.convert(site.bounds, to: header).minX, header.bounds.midX)
        XCTAssertFalse(descendants(canvas).contains {
          $0.accessibilityIdentifier() == "radius.toolbar.site-settings" && !$0.isHiddenOrHasHiddenAncestor
        })
      }
    }
  }

  func testWebHeaderExposesBothSplitButtons() throws {
    try withController { controller, _, _, _ in
      let header = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 11))
      header.layoutSubtreeIfNeeded()
      XCTAssertFalse(header.downButton.isHiddenOrHasHiddenAncestor)
      XCTAssertFalse(header.sidewaysButton.isHiddenOrHasHiddenAncestor)
      XCTAssertEqual(header.sidewaysButton.accessibilityLabel(), "Split Right")
      XCTAssertEqual(header.downButton.accessibilityLabel(), "Split Below")
      XCTAssertLessThanOrEqual(header.sidewaysButton.frame.maxX, header.downButton.frame.minX)
      var actions: [RadiusNativeSplitTitleHeader.Action] = []
      header.onAction = { actions.append($0) }
      header.sidewaysButton.isEnabled = true
      header.downButton.isEnabled = true
      header.sidewaysButton.performClick(nil)
      header.downButton.performClick(nil)
      XCTAssertEqual(actions, [.sideways, .down])
      let wideWidth = header.searchButton.frame.width
      header.frame.size.width = 580
      header.layoutSubtreeIfNeeded()
      XCTAssertTrue(header.downButton.isHidden)
      XCTAssertEqual(header.searchButton.frame.width, wideWidth)
      XCTAssertEqual(header.sidewaysButton.accessibilityLabel(), "Split Pane")
      header.splitDirectionMenu.performActionForItem(at: 0)
      header.splitDirectionMenu.performActionForItem(at: 1)
      XCTAssertEqual(actions, [.sideways, .down, .sideways, .down])
      header.frame.size.width = 280
      header.layoutSubtreeIfNeeded()
      XCTAssertTrue(header.downButton.isHidden)
      XCTAssertLessThan(header.searchButton.frame.width, wideWidth)
      XCTAssertTrue(header.searchButton.frame.contains(header.siteControl.frame))
      header.frame.size.width = 900
      header.layoutSubtreeIfNeeded()
      XCTAssertFalse(header.downButton.isHidden)
      XCTAssertEqual(header.searchButton.frame.width, wideWidth)
    }
  }

  func testHeaderSearchUsesTheWebPanesFieldAndProviderRows() throws {
    var intents: [[String: Any]] = []
    try withController(onIntent: { intents.append($0) }) { controller, canvas, _, _ in
      let header = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 11))
      header.layoutSubtreeIfNeeded()
      header.leadingInset = 100
      header.onPaneDragPress = { _ in true }
      header.layoutSubtreeIfNeeded()
      header.setTitleHovered(false, animated: false)
      XCTAssertEqual(header.moveIcon.layer?.opacity, 0)
      XCTAssertEqual(header.favicon.layer?.opacity, 0)
      let preview = header.makeDragActions()
      let root = NSView(frame: CGRect(x: 0, y: 0, width: 900, height: 500))
      for width in [CGFloat(900), 360, 720] {
        preview.present(pane: CGRect(x: 0, y: 0, width: width, height: 500), in: root,
          highlight: width == 360 ? .systemBlue : nil)
        let splitBelow = preview.icons[preview.icons.count - 2]
        XCTAssertEqual(splitBelow.isHidden, width == 360)
        XCTAssertTrue(preview.icons.allSatisfy { $0.isHidden || !$0.frame.isEmpty })
        let field = try XCTUnwrap(preview.search)
        XCTAssertEqual(preview.layer?.sublayers?.contains { $0.frame == field.frame && $0.zPosition == 1 && !$0.isHidden }, width == 360)
        XCTAssertEqual(field.siteName, "example.test")
        XCTAssertFalse(field.isHidden)
        XCTAssertEqual(field.frame.midX, preview.bounds.midX, accuracy: 1)
        XCTAssertTrue(field.frame.contains(try XCTUnwrap(preview.site).frame))
      }
      let restingFrame = header.searchButton.frame
      header.updateTrackingAreas()
      XCTAssertTrue(header.trackingAreas.contains { $0.rect.contains(CGPoint(x: restingFrame.midX, y: restingFrame.midY)) })
      let center = CGPoint(x: restingFrame.midX, y: restingFrame.midY)
      header.updateTitlePointer(center, animated: false)
      XCTAssertEqual(header.moveIcon.layer?.opacity, 1)
      XCTAssertEqual(header.titleHoverBackground.opacity, 0)
      header.updateTitlePointer(CGPoint(x: header.titleDragRect.midX, y: header.titleDragRect.midY), animated: false)
      XCTAssertEqual(header.titleHoverBackground.opacity, 1)
      header.updateTitlePointer(center, animated: false)
      XCTAssertEqual(header.titleHoverBackground.opacity, 0)
      XCTAssertEqual(header.moveIcon.layer?.opacity, 1)
      XCTAssertEqual(header.searchButton.frame, restingFrame)
      header.setTitleHovered(false, animated: false)
      XCTAssertEqual(header.moveIcon.layer?.opacity, 0)
      XCTAssertTrue(header.titleLabel.isHidden)
      XCTAssertLessThanOrEqual(header.titleDragRect.width, header.favicon.frame.width + 2 * RadiusNativeSplitTitleHeaderGeometry.titleHorizontalPadding)
      let button = header.searchButton
      XCTAssertFalse(button.isHiddenOrHasHiddenAncestor)
      let label = try XCTUnwrap(button.subviews.compactMap { $0 as? NSTextField }.first)
      XCTAssertEqual(label.stringValue, "example.test")
      XCTAssertEqual(label.frame.midX, button.bounds.midX, accuracy: 1)
      XCTAssertEqual(button.frame.midX, header.bounds.midX, accuracy: 1)
      XCTAssertTrue(button.frame.contains(header.siteControl.frame))
      let webColor = RadiusNativePaneHeaderAppearance(argb: 0xffdebb44)
      header.setPageAppearance(webColor)
      let expected = RadiusNativeOmniboxPanelTheme(dark: false, headerSearch: true, pageColor: webColor.color).surface
      XCTAssertEqual(button.layer?.backgroundColor, expected.chromeCGColor)
      button.performClick(nil)
      XCTAssertEqual(intents.last?["action"] as? String, "focus-address")
      XCTAssertTrue(controller.showOmnibox(request: .init(promptId: "header", headerSearch: true,
        targetTabId: 11, sourceNativeLayoutRevision: 3, anchorRect: .init(x: 0, y: 0, width: 1, height: 1),
        initialValue: ""), inputHandler: { _ in }, resolveHandler: { _ in }))
      let editor = try XCTUnwrap(descendants(canvas).first { $0 is RadiusNativeOmniboxEditorView } as? RadiusNativeOmniboxEditorView)
      let neutral = RadiusNativeOmniboxPanelTheme(dark: false, headerSearch: true).surface
      XCTAssertEqual(editor.debugPanelTheme.surface, neutral)
      header.setPageAppearance(.init(argb: 0xff112233))
      let emptyHeight = Double(button.bounds.height) + 6
      XCTAssertEqual(controller.omniboxDiagnosticsForTest().editorFrame.height, emptyHeight)
      XCTAssertTrue(controller.replaceOmniboxTextForTest(promptId: "header", value: "rec"))
      XCTAssertEqual(controller.omniboxDiagnosticsForTest().editorFrame.height, emptyHeight - 3)
      XCTAssertTrue(controller.replaceOmniboxTextForTest(promptId: "header", value: ""))
      XCTAssertEqual(controller.omniboxDiagnosticsForTest().editorFrame.height, emptyHeight)
      XCTAssertTrue(controller.replaceOmniboxTextForTest(promptId: "header", value: "rec"))
      let rows = [RadiusNativeOmniboxSuggestion(id: "recent", title: "Recent search", url: "https://example.test")]
      XCTAssertTrue(controller.updateOmnibox(.init(appearance: "light", suggestions: rows)))
      canvas.layoutSubtreeIfNeeded()
      let diagnostics = controller.omniboxDiagnosticsForTest()
      XCTAssertEqual(diagnostics.value, "rec")
      XCTAssertEqual(editor.debugPanelTheme.surface, neutral)
      let frame = diagnostics.editorFrame
      XCTAssertEqual(frame.width, Double(button.bounds.width) + 14, accuracy: 1)
      XCTAssertEqual(frame.y, Double(button.convert(button.bounds, to: canvas).minY) - 3, accuracy: 1)
      XCTAssertEqual(frame.height, 65)
      let queryIcon = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.omnibar.search-icon" })
      let restingIcon = try XCTUnwrap(button.subviews.compactMap { $0 as? NSImageView }.first)
      XCTAssertEqual(queryIcon.convert(queryIcon.bounds, to: canvas).midX,
        restingIcon.convert(restingIcon.bounds, to: canvas).midX, accuracy: 0.5)
      XCTAssertEqual(diagnostics.textFieldFrame.y + diagnostics.textFieldFrame.height / 2,
        frame.y + 3 + Double(button.bounds.height) / 2, accuracy: 0.5)
      let row = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier().hasPrefix("radius.omnibar.suggestion.") && !$0.isHiddenOrHasHiddenAncestor })
      let rowIcon = try XCTUnwrap(row.subviews.compactMap { $0 as? NSImageView }.first { !$0.isHidden })
      let rowLabel = try XCTUnwrap(row.subviews.compactMap { $0 as? NSTextField }.first { $0.stringValue.contains("Recent search") })
      XCTAssertEqual(queryIcon.convert(queryIcon.bounds, to: canvas).midX, rowIcon.convert(rowIcon.bounds, to: canvas).midX, accuracy: 0.5)
      let input = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.omnibar.input" })
      XCTAssertEqual(input.convert(input.bounds, to: canvas).minX, rowLabel.convert(rowLabel.bounds, to: canvas).minX, accuracy: 0.5)
      let terms = ["recipes", "recent searches", "record store", "recycling", "recipe ideas", "record player", "recreation", "recovery"]
      let fullList = terms.map { RadiusNativeOmniboxSuggestion(id: $0, title: $0, type: "search-suggest") }
      XCTAssertTrue(controller.updateOmnibox(.init(suggestions: fullList, selection: .init(line: 0, matchId: terms[0]))))
      canvas.layoutSubtreeIfNeeded()
      XCTAssertEqual(controller.omniboxDiagnosticsForTest().editorFrame.height, 275)
      XCTAssertFalse(header.siteControl.superview === header)
      let accessory = header.siteControl.convert(header.siteControl.bounds, to: canvas)
      XCTAssertGreaterThanOrEqual(accessory.minX, input.convert(input.bounds, to: canvas).maxX)
      try image(canvas, name: "web-header-search")
      let siteControl = try XCTUnwrap(header.siteControl as? RadiusNativeSiteControlView)
      siteControl.debugPerformOpenMenu()
      XCTAssertFalse(controller.omniboxDiagnosticsForTest().active)
      XCTAssertTrue(header.siteControl.superview === header)
      XCTAssertTrue(button.frame.contains(header.siteControl.frame))
    }
  }

  func testInternalPagesOmitSiteSettings() throws {
    for url in ["radius://terminal/", "radius://newtab/", "chrome://settings/", "about:blank"] {
      try withController(webURL: url) { controller, canvas, _, _ in
        XCTAssertTrue(controller.debugSplitTitleHeader(tabId: 11)?.searchButton.isHidden ?? true)
        XCTAssertFalse(descendants(canvas).contains {
          $0.accessibilityIdentifier().hasPrefix("radius.toolbar.site-settings") && !$0.isHiddenOrHasHiddenAncestor
        }, url)
      }
    }
  }

  func testSwitchingFromAWebPageToChatHidesPageControls() throws {
    try withController { controller, canvas, _, _ in
      let ids = ["navigate-back", "navigate-forward", "reload"]
      @MainActor func visible(_ id: String) -> Bool {
        descendants(canvas).contains {
          $0.accessibilityIdentifier() == "radius.toolbar.\(id)" && !$0.isHiddenOrHasHiddenAncestor
        }
      }
      for id in ids { XCTAssertTrue(visible(id), id) }
      controller.update(state: .init(revision: 2, shellId: "sidebar-browser-test", activeTabId: 12,
        tabs: [.init(tabId: 12, title: "New Chat", url: "radius://chat/", active: true)]), animated: false)
      canvas.layoutSubtreeIfNeeded()
      for id in ids { XCTAssertFalse(visible(id), id) }
      XCTAssertTrue(visible("toggle-sidebar"))
    }
  }

  func testEmptyWindowKeepsSidebarToggleAndDisablesPageNavigation() throws {
    try withController { controller, canvas, _, _ in
      controller.update(state: .init(revision: 2, shellId: "sidebar-browser-test", sidebarWidth: 290, tabs: []), animated: false)
      canvas.layoutSubtreeIfNeeded()
      let toggle = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.toggle-sidebar" })
      XCTAssertFalse(toggle.isHiddenOrHasHiddenAncestor)
      for id in ["navigate-back", "navigate-forward", "reload"] {
        let button = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.\(id)" } as? NSButton)
        XCTAssertFalse(button.isEnabled, id)
        XCTAssertTrue(button.isHiddenOrHasHiddenAncestor, id)
      }
    }
  }

  func testEmptySidebarHasNoURLField() throws {
    try withController { controller, canvas, _, _ in
      controller.update(state: .init(revision: 2, shellId: "sidebar-browser-test", sidebarWidth: 290, tabs: []), animated: false)
      XCTAssertFalse(descendants(canvas).contains {
        $0.identifier?.rawValue == "radius.toolbar.url-glass" && !$0.isHiddenOrHasHiddenAncestor
      })
    }
  }

  func testRetiredFooterSearchKeepsItsNativeShortcutWithoutCreatingTabs() throws {
    var intents: [[String: Any]] = []
    try withController(onIntent: { intents.append($0) }) { controller, canvas, _, _ in
      let searches = descendants(canvas).filter { $0.accessibilityIdentifier() == "radius.native-shell.tab-search" }
      XCTAssertEqual(searches.count, 0, "Search Tabs lives in the omnibox, not a duplicated footer button")
      XCTAssertFalse(descendants(canvas).contains { $0.accessibilityIdentifier() == "radius.sidebar.new-tab" })
      let before = controller.debugSidebarAddressFrame
      XCTAssertTrue(controller.openTabSearchFromShortcut(allowCollapsedSidebarReveal: false))
      XCTAssertEqual(intents.count, 1)
      let json = try XCTUnwrap(intents.last)
      XCTAssertEqual(json["action"] as? String, "open-tab-search")
      let anchor = try XCTUnwrap(json["anchorRect"] as? [String: Any])
      XCTAssertEqual(anchor["x"] as? CGFloat, 0)
      XCTAssertEqual(anchor["y"] as? CGFloat, 0)
      XCTAssertEqual(controller.debugSidebarAddressFrame, before)
      XCTAssertEqual(controller.state.tabs.count, 2, "View dispatch does not invent a tab")
      XCTAssertFalse(descendants(canvas).contains { $0.accessibilityIdentifier() == "radius.native-shell.clear-tabs" })
    }
  }

  func testNewTabSitsBesideBellAndUsesNewTabIntent() throws {
    var intents: [[String: Any]] = []
    try withController(chat: true, onIntent: { intents.append($0) }) { _, canvas, _, _ in
      @MainActor func button(_ id: String) throws -> NSButton {
        try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar." + id } as? NSButton)
      }
      let group = try button("new-tab")
      let bell = try button("notifications")
      XCTAssertFalse(group.isHiddenOrHasHiddenAncestor)
      XCTAssertNotNil(group.image)
      XCTAssertEqual(group.frame.size, bell.frame.size)
      XCTAssertEqual(group.frame.maxX + RadiusNativeNavigationChromeGeometry.gap, bell.frame.minX)
      try image(canvas, name: "new-tab")
      group.performClick(nil)
      XCTAssertEqual(intents.last?["action"] as? String, "new-tab")
      XCTAssertNil(intents.last?["tabId"])
    }
  }

  func testReviewSplitKeepsChatTitleWhenWebsiteIsFocused() throws {
    try withController { controller, canvas, _, _ in
      let bell = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.toolbar.notifications"
      } as? RadiusNativeNavigationButton)
      bell.performClick(nil)
      for stacked in [false, true] {
        controller.update(state: .init(revision: stacked ? 3 : 2, shellId: controller.state.shellId,
          stackSplitTabFavicons: stacked, activeTabId: 11,
          tabs: [.init(tabId: 11, title: "Website", active: true), .init(tabId: 12, title: "Plan", isChatPane: true)],
          splitLayout: .init(slots: [.init(id: "slot", root: .split(id: "split", axis: .horizontal,
            children: [.leaf(id: "web", tabId: 11), .leaf(id: "chat", tabId: 12)],
            sizes: [0.5, 0.5]))], activeSlotId: "slot", focusedCellId: "web")), animated: false)
        canvas.layoutSubtreeIfNeeded()
        let row = try XCTUnwrap(descendants(canvas).compactMap { $0 as? RadiusNativeTabRowView }
          .first { $0.item.tabIds == [11, 12] && !$0.isHiddenOrHasHiddenAncestor })
        let titles = descendants(row).compactMap { $0 as? RadiusNativeInlineTabTitle }
          .filter { !$0.isHiddenOrHasHiddenAncestor }
        XCTAssertEqual(titles.map(\.stringValue), ["Plan"])
      }
    }
  }

  func testBellTogglesReviewQueueAndBlueSelection() throws {
    try withController { controller, canvas, _, _ in
      let bell = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.toolbar.notifications"
      } as? RadiusNativeNavigationButton)
      let restingTint = bell.contentTintColor
      for enabled in [true, false] {
        bell.performClick(nil)
        canvas.layoutSubtreeIfNeeded()
        XCTAssertEqual(bell.state, enabled ? .on : .off)
        XCTAssertEqual(bell.contentTintColor?.usingColorSpace(.sRGB),
          (enabled ? NSColor.systemBlue : restingTint)?.usingColorSpace(.sRGB))
        let calendar = Calendar.autoupdatingCurrent
        let weekday = calendar.standaloneWeekdaySymbols[calendar.component(.weekday, from: Date()) - 1]
        XCTAssertEqual(descendants(canvas).contains { $0.accessibilityLabel() == weekday && !$0.isHiddenOrHasHiddenAncestor }, enabled)
        XCTAssertFalse(descendants(canvas).contains { $0.accessibilityLabel() == "Priority" && !$0.isHiddenOrHasHiddenAncestor })
        if enabled {
          let heading = try XCTUnwrap(descendants(canvas).compactMap { $0 as? RadiusNativeTabLabel }
            .first { $0.stringValue == weekday && !$0.isHiddenOrHasHiddenAncestor })
        XCTAssertEqual(heading.frame.minX, RadiusNativeGroupHeaderChrome.sectionInset)
          XCTAssertEqual(heading.font.pointSize, RadiusNativeGroupHeaderChrome.sectionFontSize)
          XCTAssertEqual(heading.lineHeight, RadiusNativeGroupHeaderChrome.sectionLineHeight)
          @MainActor func orderedTabs() -> [Int] {
            descendants(canvas).compactMap { $0 as? RadiusNativeTabRowView }
              .filter { $0.item.id.hasPrefix("review-tab-") }
              .sorted { $0.frame.minY < $1.frame.minY }.flatMap { $0.item.tabIds }
          }
          XCTAssertEqual(orderedTabs(), [11, 12])
          controller.update(state: .init(revision: 2, shellId: controller.state.shellId,
            activeTabId: 12, tabs: controller.state.tabs), animated: false)
          XCTAssertEqual(orderedTabs(), [11, 12])
        }
      }
    }
  }

  func testSectionHeaderOffersAnInlineChatActionAndDisclosure() throws {
    var intents: [[String: Any]] = []
    try withController(onIntent: { intents.append($0) }) { controller, canvas, _, _ in
      for (index, collapsed) in [false, true].enumerated() {
        controller.update(state: .init(revision: index + 2, shellId: "sidebar-browser-test",
          tabs: [.init(tabId: 1, title: "Chat")],
          tabGroups: [.init(id: "section", name: "Forest", tabIds: [1], collapsed: collapsed)]), animated: false)
        canvas.layoutSubtreeIfNeeded()
        let views = descendants(canvas)
        XCTAssertFalse(views.contains { $0.accessibilityIdentifier() == "radius.native-shell.new-tab" })
        let add = try XCTUnwrap(views.first { $0.accessibilityIdentifier() == "radius.native-shell.group.section.action" } as? NSButton)
        let disclosure = try XCTUnwrap(views.first { $0.accessibilityIdentifier() == "radius.native-shell.group.section.disclosure" })
        XCTAssertEqual(add.accessibilityLabel(), "New chat in Forest")
        XCTAssertEqual(add.alphaValue, 1)
        XCTAssertEqual(disclosure.alphaValue, 1)
        XCTAssertLessThan(disclosure.frame.maxX, add.frame.minX)
        add.performClick(nil)
        XCTAssertEqual(intents.last?["command"] as? String, "new-tab-in-group")
        XCTAssertEqual(intents.last?["groupId"] as? String, "section")
      }
      controller.update(state: .init(revision: 4, shellId: "sidebar-browser-test",
        tabs: [.init(tabId: 2, title: "Other")],
        tabGroups: [.init(id: "section", name: "Forest", tabIds: [], collapsed: false)]), animated: false)
      canvas.layoutSubtreeIfNeeded()
      let controls = descendants(canvas).filter { !$0.isHiddenOrHasHiddenAncestor }
      XCTAssertFalse(controls.contains { $0.accessibilityIdentifier() == "radius.native-shell.group.section.clear" })
      let add = try XCTUnwrap(controls.first { $0.accessibilityIdentifier() == "radius.native-shell.group.section.action" } as? NSButton)
      intents.removeAll()
      add.performClick(nil)
      XCTAssertEqual(intents.last?["command"] as? String, "new-tab-in-group")
    }
  }

  func testFooterSpaceCreationStaysRightAlignedAcrossSidebarWidthsAndEmptyWindows() throws {
    for dark in [false, true] {
      for width in [180.0, 220, 290, 360] {
        var intents: [[String: Any]] = []
        try withController(dark: dark, sidebarWidth: width, onIntent: { intents.append($0) }) { controller, canvas, _, _ in
          controller.update(state: .init(revision: 2, shellId: "sidebar-browser-test", dark: dark,
            sidebarWidth: width, tabs: []), animated: false)
          let footer = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.native-shell.add-space" } as? NSButton)
          XCTAssertTrue(footer.isHiddenOrHasHiddenAncestor, "No creation affordance without an eligible profile")
          controller.update(state: .init(revision: 3, shellId: "sidebar-browser-test",
            spaceCreation: .init(profileId: "test", profiles: [.init(id: "test", name: "Test")]),
            dark: dark, sidebarWidth: width, tabs: []), animated: false)
          let address = controller.debugSidebarAddressFrame
          XCTAssertEqual(address.maxX, width - 2)
          XCTAssertEqual(footer.frame.maxX, address.maxX)
          XCTAssertEqual(footer.frame.size, CGSize(width: 28, height: 28))
          XCTAssertEqual(footer.accessibilityLabel(), "New Space")
          let host = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.native-shell.connect-remote-host" } as? NSButton)
          XCTAssertEqual(host.accessibilityLabel(), "Connect Remote Host")
          XCTAssertEqual(host.frame.maxX + 6, footer.frame.minX)
          XCTAssertEqual(host.frame.midY, footer.frame.midY)
          let palette = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.native-shell.command-palette" } as? NSButton)
          XCTAssertEqual(palette.accessibilityLabel(), "Command Palette")
          XCTAssertEqual(palette.frame.minX, address.minX)
          XCTAssertEqual(palette.frame.midY, host.frame.midY)
          XCTAssertLessThan(palette.frame.maxX, host.frame.minX)
          palette.performClick(nil)
          XCTAssertEqual(intents.last?["action"] as? String, "open-command-palette")
          for button in [palette, host, footer] {
            let glass = try XCTUnwrap(button.superview?.subviews.first {
              $0.identifier?.rawValue == button.accessibilityIdentifier() + "-glass"
            } as? RadiusNativeGlassEffectView)
            XCTAssertEqual(glass.frame, button.frame)
            XCTAssertEqual(glass.autoresizingMask, button.autoresizingMask)
            let sidebar = try XCTUnwrap(button.superview)
            let size = sidebar.frame.size
            sidebar.setFrameSize(CGSize(width: size.width, height: size.height - 12))
            XCTAssertEqual(glass.frame, button.frame)
            sidebar.setFrameSize(size)
            XCTAssertEqual(glass.frame, button.frame)
            XCTAssertFalse(glass.isHiddenOrHasHiddenAncestor)
            XCTAssertEqual(button.image?.size, NSSize(width: 18, height: 18))
            XCTAssertTrue(button.image?.isTemplate == true)
          }
          if width == 290 {
            canvas.layoutSubtreeIfNeeded()
            try image(canvas, name: dark ? "footer-actions-dark" : "footer-actions-light")
          }
          host.performClick(nil)
          XCTAssertEqual(intents.last?["action"] as? String, "connect-remote-host")
          XCTAssertTrue(footer.isEnabled)
          XCTAssertFalse(footer.isHiddenOrHasHiddenAncestor)
        }
      }
    }
  }



  func testPageActionsAreBoundedEnabledAndResolveOnlyOnce() throws {
    for dark in [false, true] {
      let session = RadiusNativeSidebarPageActions()
      var chosen: [RadiusNativeSidebarPageAction] = []
      let presentation = RadiusNativeSinglePaneLayout(enabled: true, targetWebContentsId: 11,
        extensionToolbarVisible: true, extensionActions: [
          .init(extensionId: "first", title: "Test Extension", enabled: true),
          .init(extensionId: "disabled", title: String(repeating: "Long extension name ", count: 30), enabled: false)
        ], terminalActionVisible: true, diffActionVisible: true, pwaInstallActionVisible: true,
         bookmarkActionVisible: true, siteMenuVisible: true)
      let content = session.makeContent(presentation: presentation, dark: dark, onAction: { chosen.append($0) })
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 300, height: 650), styleMask: [.borderless], backing: .buffered, defer: true)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let canvas = Canvas(frame: .init(x: 0, y: 0, width: 300, height: 650)); canvas.dark = dark
      window.contentView = canvas
      content.view.frame.origin = CGPoint(x: 20, y: 20); canvas.addSubview(content.view)
      canvas.layoutSubtreeIfNeeded()
      let buttons = descendants(content.view).compactMap { $0 as? NSButton }
      XCTAssertEqual(buttons.count, 8)
      XCTAssertTrue(buttons.allSatisfy { content.view.bounds.contains($0.convert($0.bounds, to: content.view)) })
      let extensionButton = try XCTUnwrap(buttons.first { $0.title == "Test Extension" })
      XCTAssertFalse(try XCTUnwrap(buttons.first { $0.title.hasPrefix("Long extension") }).isEnabled)
      try image(canvas, name: dark ? "page-actions-dark" : "page-actions-light")
      extensionButton.performClick(nil); extensionButton.performClick(nil)
      XCTAssertEqual(chosen, [.extensionAction("first")])
      XCTAssertFalse(window.isVisible)
    }
  }

  func testCompactSplitRetainsPerPaneAddressAndCloseWithoutProductActionOverflow() throws {
    let chrome = RadiusNativeSidebarBrowserGeometry.splitToolbar(address: .init(x: 300, y: 12, width: 310, height: 31), close: true)
    XCTAssertEqual(chrome.closeSplitControlFrame?.maxX, 610)
    XCTAssertEqual(chrome.omniboxSurfaceFrame?.minX, 364)
    XCTAssertNotNil(chrome.siteControlFrame); XCTAssertNotNil(chrome.splitControlFrame)
    XCTAssertNil(chrome.extensionToolbarFrame);
    XCTAssertTrue(try XCTUnwrap(chrome.omniboxSurfaceFrame).contains(try XCTUnwrap(chrome.siteControlFrame)))
  }

  func testPageActionsScrollWithoutDroppingExtensions() throws {
    let session = RadiusNativeSidebarPageActions()
    let content = session.makeContent(presentation: .init(enabled: true, targetWebContentsId: 11,
      extensionToolbarVisible: true, extensionActions: (0..<30).map {
        .init(extensionId: "extension-\($0)", title: "Extension \($0)")
      }), dark: false, maxHeight: 300, onAction: { _ in })
    content.view.layoutSubtreeIfNeeded()
    XCTAssertLessThanOrEqual(content.view.frame.height, 300)
    let scroll = try XCTUnwrap(content.view.subviews.first as? NSScrollView)
    XCTAssertGreaterThan(try XCTUnwrap(scroll.documentView).frame.height, scroll.bounds.height)
    XCTAssertEqual(descendants(content.view).compactMap { $0 as? NSButton }.filter { $0.title.hasPrefix("Extension ") }.count, 30)
  }

  func testCompactSplitHasOnlyOneToolbarEvenWhenBookmarksPreferenceIsVisible() throws {
    let panes: [RadiusNativeSplitPaneGeometry] = [
      .init(cellId: "cell-0", tabId: 11, frame: CGRect(x: 0, y: 0, width: 400, height: 700), focused: true),
      .init(cellId: "cell-1", tabId: 12, frame: CGRect(x: 400, y: 0, width: 400, height: 700), focused: false)
    ]
    let presentations = panes.map { pane in RadiusNativeSplitPaneToolbar(
      presentationRevision: 1, cellId: pane.cellId, tabId: pane.tabId, bookmarksVisible: true,
      addressBarPresentation: .init(tabId: pane.tabId, url: "about:blank")) }
    let contexts = RadiusNativeFocusedSplitPaneToolbarResolver.resolveAll(presentations: presentations,
      panes: panes, contentFullscreen: false, sidebarNavigation: true)
    XCTAssertEqual(contexts.count, 2)
    XCTAssertTrue(contexts.allSatisfy { !$0.showsBookmarksBar && $0.presentation.bookmarksVisible })
    let viewports = RadiusNativeSplitViewportGeometryEngine.layout(panes: panes, toolbarContexts: contexts, contentFullscreen: false)
    XCTAssertEqual(viewports.count, 2)
    XCTAssertTrue(viewports.allSatisfy { $0.viewportRect.y == 39 })
  }

  private func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
  private func image(_ canvas: NSView, name: String) throws {
    guard let directory = ProcessInfo.processInfo.environment["RADIUS_SIDEBAR_BROWSER_IMAGES"] else { return }
    let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(canvas.bounds.width * 2),
      pixelsHigh: Int(canvas.bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
      isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    bitmap.size = canvas.bounds.size
    canvas.cacheDisplay(in: canvas.bounds, to: bitmap)
    try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
    try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: URL(fileURLWithPath: directory).appendingPathComponent(name + ".png"))
  }
}
