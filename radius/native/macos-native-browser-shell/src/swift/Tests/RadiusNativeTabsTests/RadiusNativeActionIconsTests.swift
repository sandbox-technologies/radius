import AppKit
import XCTest

@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeActionIconsTests: XCTestCase {
  func testEveryBuiltInUsesItsMappedSymbolAndTheSymbolExists() throws {
    XCTAssertFalse(RadiusNativeActionIcons.symbolsByActionID.isEmpty)
    for (id, symbol) in RadiusNativeActionIcons.symbolsByActionID {
      XCTAssertFalse(symbol.contains("bolt"), id)
      XCTAssertNotEqual(symbol, "command", id)
      XCTAssertNotNil(NSImage(systemSymbolName: symbol, accessibilityDescription: nil), "\(id): \(symbol)")
      // Renaming or disabling an action must not change its semantic icon.
      for reason in [nil, "Select a tab first."] as [String?] {
        let row = RadiusNativeOmniboxRowPresentation(suggestion: .init(
          id: id, title: "My renamed action", type: "radius-command", actionId: id,
          actionDisabledReason: reason))
        XCTAssertEqual(row.icon, .systemSymbol(symbol), id)
      }
    }
  }

  func testCustomURLsAndUnknownCommandsHaveNeutralNonLightningFallbacks() {
    for (id, symbol) in [("custom.dashboard", "link"), ("future.unknown", "command")] {
      let row = RadiusNativeOmniboxRowPresentation(suggestion: .init(
        id: id, title: "Anything", type: "radius-command", actionId: id))
      XCTAssertEqual(row.icon, .systemSymbol(symbol))
      XCTAssertNotNil(NSImage(systemSymbolName: symbol, accessibilityDescription: nil))
    }
    XCTAssertEqual(RadiusNativeActionIcons.symbol(for: nil), "command")
  }

  func testSymbolsSupportTheMinimumMacOSVersion() throws {
    // Read-only audit of the installed symbol catalog, not a runtime dependency.
    let url = URL(fileURLWithPath: "/System/Library/CoreServices/CoreGlyphs.bundle/Contents/Resources/name_availability.plist")
    guard FileManager.default.fileExists(atPath: url.path) else {
      throw XCTSkip("This OS does not expose symbol availability metadata")
    }
    let metadata = try XCTUnwrap(PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil) as? [String: Any])
    let symbols = try XCTUnwrap(metadata["symbols"] as? [String: String])
    let releases = try XCTUnwrap(metadata["year_to_release"] as? [String: [String: String]])
    for symbol in Set(RadiusNativeActionIcons.symbolsByActionID.values).union(["link", "command"]) {
      let year = try XCTUnwrap(symbols[symbol], symbol)
      let release = try XCTUnwrap(releases[year]?["macOS"], symbol)
      XCTAssertNotEqual(release.compare("13.0", options: .numeric), .orderedDescending, "\(symbol): macOS \(release)")
    }
  }

  private struct Command: Decodable {
    let id: String
    let label: String
  }

  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  func testEveryIconRendersInRealActionRowsInLightAndDarkMenus() throws {
    var commands = RadiusNativeActionIcons.symbolsByActionID.keys.sorted().map { Command(id: $0, label: $0) }
    if let path = ProcessInfo.processInfo.environment["RADIUS_ACTION_ICON_CATALOG_PATH"] {
      commands = try JSONDecoder().decode([Command].self, from: Data(contentsOf: URL(fileURLWithPath: path)))
      XCTAssertEqual(Set(commands.map(\.id)), Set(RadiusNativeActionIcons.symbolsByActionID.keys))
    }
    commands.append(Command(id: "custom.dashboard", label: "Open Dashboard"))
    for dark in [false, true] {
      for offset in stride(from: 0, to: commands.count, by: 8) {
        let page = Array(commands[offset..<min(offset + 8, commands.count)])
        let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 850, height: 650),
          styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let editor = RadiusNativeOmniboxEditorView(frame: .zero)
        editor.commandPalette = true
        window.contentView?.addSubview(editor)
        XCTAssertTrue(editor.show(request: .init(promptId: "icon-audit",
          anchorRect: .init(x: 40, y: 40, width: 720, height: 456), initialValue: "",
          appearance: dark ? "dark" : "light",
          actions: page.map { .init(id: $0.id, title: $0.label, type: "radius-command", actionId: $0.id) },
          actionsTabEnabled: true, initialActionsMode: true), onInput: { _ in }, onResolve: { _ in }))
        editor.layoutSubtreeIfNeeded()
        let rows = descendants(editor).filter {
          !$0.isHidden && $0.accessibilityIdentifier().hasPrefix("radius.omnibar.suggestion.")
        }
        XCTAssertEqual(rows.count, page.count)
        for (row, command) in zip(rows, page) {
          let imageView = try XCTUnwrap(row.subviews.compactMap { $0 as? NSImageView }.first)
          XCTAssertFalse(imageView.isHidden, command.id)
          XCTAssertNotNil(imageView.image?.tiffRepresentation, command.id)
          let size = RadiusNativeOmniboxRowMetrics.iconSize
          let optics = RadiusNativeActionIconOptics.forSymbol(RadiusNativeActionIcons.symbol(for: command.id))
          XCTAssertEqual(imageView.frame, optics.frame(in: CGRect(x: 22 - size / 2,
            y: (row.bounds.height - size) / 2, width: size, height: size)))
          let iconTile = try XCTUnwrap(row.subviews.first {
            $0.accessibilityIdentifier() == "radius.omnibar.action-icon-background"
          })
          XCTAssertFalse(iconTile.isHidden, "Every action icon needs its background: \(command.id)")
          XCTAssertEqual(iconTile.frame.size, CGSize(width: 24, height: 24))
          XCTAssertTrue(row.accessibilityLabel()?.contains(command.label) == true, command.id)
        }
        let scroll = try XCTUnwrap(descendants(editor).compactMap { $0 as? NSScrollView }.first)
        XCTAssertFalse(scroll.hasVerticalScroller)
        if let directory = ProcessInfo.processInfo.environment["RADIUS_ACTION_ICON_SCREENSHOT_DIR"] {
          let bitmap = try XCTUnwrap(editor.bitmapImageRepForCachingDisplay(in: editor.bounds))
          editor.cacheDisplay(in: editor.bounds, to: bitmap)
          let url = URL(fileURLWithPath: directory).appendingPathComponent("icons-\(dark ? "dark" : "light")-\(offset / 8 + 1).png")
          try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: url)
        }
        XCTAssertFalse(window.isVisible, "Icon verification must not interrupt the user's desktop")
      }
    }
  }
}
