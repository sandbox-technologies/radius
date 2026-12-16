import AppKit
import XCTest

@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSiteOfferLayoutTests: XCTestCase {
  func testSiteOffersFitAtNormalAndNarrowWidths() throws {
    try check(width: 600, siteName: "YouTube", expectedTitle: "Search YouTube", dark: false, capture: "normal")
    try check(width: 320, siteName: "YouTube", expectedTitle: "Search YouTube", dark: false, capture: "narrow")
    try check(width: 320, siteName: "Customer Support Knowledge Base", expectedTitle: "Site search", dark: true, capture: "long-site")
  }

  func testScopedPaneSearchMatchesTheFloatingPalette() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 840, height: 480),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let site = RadiusAddressFieldSite(id: "github", name: "GitHub", keywords: ["gh"], color: "#854CE6", recent: [])
    for width: CGFloat in [414, 200] {
      var paletteFrames: [CGRect] = []
      for pane in [false, true] {
        let editor = RadiusNativeOmniboxEditorView(frame: .zero)
        let header = pane ? RadiusNativeSplitTitleHeader(frame: .zero) : nil
        editor.commandPalette = true
        window.contentView?.addSubview(editor)
        defer { editor.dismissActiveSession(); editor.removeFromSuperview() }
        let request = RadiusNativeOmniboxShowRequest(promptId: "github", headerSearch: pane,
          siteSearch: .init(space: true, sites: [site]), anchorRect: .init(x: 40, y: 20, width: width, height: 350),
          initialValue: "", appearance: "light", windowCommandPalette: !pane)
        XCTAssertTrue(editor.show(request: request, header: header, onInput: { _ in }, onResolve: { _ in }))
        editor.debugReplaceText("gh")
        XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertTab(_:))))
        editor.layoutSubtreeIfNeeded()
        func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
        let views = descendants(editor)
        let badge = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeOmniboxActionsBadge }.first)
        let input = try XCTUnwrap(views.first { $0.accessibilityIdentifier() == "radius.omnibar.input" } as? NSTextField)
        let lens = try XCTUnwrap(views.first { $0.accessibilityIdentifier() == "radius.omnibar.search-icon" })
        let frames = [editor.frame, badge.frame, input.frame]
        XCTAssertTrue(lens.isHidden)
        XCTAssertEqual(input.placeholderString, "Search GitHub")
        XCTAssertEqual(editor.debugFrameHeight, RadiusNativeOmniboxPanelLayout.compactInputHeight)
        if let header {
          XCTAssertEqual(frames, paletteFrames)
          XCTAssertEqual(header.searchButton.alphaValue, 0)
          XCTAssertEqual(header.siteControl.alphaValue, 0)
          if width == 414 { try snapshot(editor, "github-pane") }
          badge.performClick(nil)
          editor.layoutSubtreeIfNeeded()
          XCTAssertTrue(badge.isHidden)
          XCTAssertFalse(lens.isHidden)
          XCTAssertEqual(header.searchButton.alphaValue, 1)
          XCTAssertEqual(header.siteControl.alphaValue, 1)
        } else {
          paletteFrames = frames
        }
      }
    }
  }

  private func check(width: CGFloat, siteName: String, expectedTitle: String, dark: Bool, capture: String) throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 840, height: 480),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let editor = RadiusNativeOmniboxEditorView(frame: .zero)
    editor.commandPalette = true
    window.contentView?.addSubview(editor)
    let alias = siteName == "YouTube" ? "yt" : "kb"
    var site = RadiusAddressFieldSite(id: alias, name: siteName, keywords: [alias], color: "#FF0033", recent: [])
    if siteName == "YouTube" {
      let assets = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .appendingPathComponent("../../../../../../assets/settings/search-sites/www.youtube.com.png")
      site.faviconDataUri = "data:image/png;base64," + (try Data(contentsOf: assets)).base64EncodedString()
    }
    let request = RadiusNativeOmniboxShowRequest(promptId: capture,
      siteSearch: .init(space: true, sites: [site]), anchorRect: .init(x: 20, y: 20, width: width, height: 350),
      initialValue: "", appearance: dark ? "dark" : "light")
    XCTAssertTrue(editor.show(request: request, onInput: { _ in }, onResolve: { _ in }))
    editor.debugReplaceText(alias)
    editor.layoutSubtreeIfNeeded()
    func find(_ id: String, in view: NSView) -> NSTextField? {
      if view.accessibilityIdentifier() == id { return view as? NSTextField }
      return view.subviews.lazy.compactMap { find(id, in: $0) }.first
    }
    let title = try XCTUnwrap(find("radius.omnibar.site-offer", in: editor))
    let key = try XCTUnwrap(find("radius.omnibar.site-offer-key", in: editor))
    let input = try XCTUnwrap(find("radius.omnibar.input", in: editor))
    XCTAssertEqual(title.stringValue, expectedTitle)
    XCTAssertEqual(title.accessibilityLabel(), "Search " + siteName)
    XCTAssertEqual(key.stringValue, "Tab ⇥")
    for label in [title, key] {
      XCTAssertFalse(label.isHiddenOrHasHiddenAncestor)
      XCTAssertGreaterThanOrEqual(label.bounds.width, ceil(label.attributedStringValue.size().width) + 5)
    }
    let icon = try XCTUnwrap(title.superview?.subviews.compactMap { $0 as? NSImageView }.first {
      $0.accessibilityIdentifier() == "radius.omnibar.site-offer-icon"
    })
    XCTAssertNotNil(icon.image)
    XCTAssertFalse(icon.isHiddenOrHasHiddenAncestor)
    XCTAssertLessThanOrEqual(input.frame.maxX + 7, icon.frame.minX)
    XCTAssertLessThanOrEqual(icon.frame.maxX + 4, title.frame.minX)
    XCTAssertLessThanOrEqual(title.frame.maxX + 7, key.frame.minX)
    XCTAssertGreaterThanOrEqual(input.frame.width, 64)
    try snapshot(editor, capture)
    if capture == "normal" {
      XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertTab(_:))))
      editor.layoutSubtreeIfNeeded()
      XCTAssertTrue(key.isHidden)
      XCTAssertTrue(icon.isHidden)
      let pill = try XCTUnwrap(title.superview?.subviews.compactMap { $0 as? RadiusNativeOmniboxActionsBadge }.first)
      XCTAssertFalse(pill.isHiddenOrHasHiddenAncestor)
      XCTAssertEqual(pill.subviews.compactMap { $0 as? NSTextField }.first?.stringValue, siteName)
      XCTAssertTrue(pill.subviews.compactMap { $0 as? NSImageView }.isEmpty)
      XCTAssertEqual(editor.debugTextValue, "")
      try snapshot(editor, "active")
    }
  }

  private func snapshot(_ editor: NSView, _ name: String) throws {
    guard let directory = ProcessInfo.processInfo.environment["RADIUS_SITE_OFFER_SCREENSHOT_DIR"] else { return }
    editor.displayIfNeeded()
    let bitmap = try XCTUnwrap(editor.bitmapImageRepForCachingDisplay(in: editor.bounds))
    editor.cacheDisplay(in: editor.bounds, to: bitmap)
    try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
      .write(to: URL(fileURLWithPath: directory).appendingPathComponent(name + ".png"))
  }
}
