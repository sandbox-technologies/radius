import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeAppUpdateTests: XCTestCase {
  func testUpdateRemainsInItsFooterSlotWhileCreatingASpace() throws {
    _ = NSApplication.shared
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    for width in [180.0, 320, 600] {
      for dark in [false, true] {
        let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 780),
          styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let content = try XCTUnwrap(window.contentView)
        let suite = "SpaceDraftUpdate.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        let state = RadiusNativeBrowserShellState(shellId: suite,
          spaces: [.init(id: "work", name: "Work", color: "#7DAFEF", active: true)],
          spaceCreation: .init(profileId: "work", profiles: [.init(id: "work", name: "Default")]),
          dark: dark, sidebarWidth: width, downloadsPresentation: .init(visible: true))
        var intents: [[String: Any]] = []
        let controller = RadiusNativeBrowserShellController(sourceView: content, state: state,
          intentHandler: { intents.append($0) }, sidebarPreferenceStore: .init(defaults: defaults))
        controller.debugSetReducedMotion(true)
        XCTAssertTrue(controller.attach())
        defer { controller.detach(); window.close(); defaults.removePersistentDomain(forName: suite) }
        let views = descendants(content)
        let update = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeAppUpdateControl }.first)
        let plus = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeAddSpaceButton }.first)
        let form = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeSpaceCreationView }.first)
        let spaces = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeSpacesView }.first)
        controller.updateAppUpdate(.init(visible: true, enabled: true))
        let slot = update.frame, parent = update.superview, plusFrame = plus.frame
        plus.sendAction(try XCTUnwrap(plus.action), to: plus.target)
        XCTAssertFalse(form.isHidden)
        form.nameField.stringValue = "Keep my draft"
        let draftID = form.draftId
        for presentation in [
          RadiusNativeAppUpdatePresentation(visible: true, enabled: true),
          .init(visible: true, enabled: false, label: "Updating…", tooltip: "Downloading 43%"),
          .init(), // Updater/dev-preview visibility still takes precedence.
          .init(visible: true, enabled: true, label: "Restart", tooltip: "Ready", action: .installUpdate),
        ] {
          controller.updateAppUpdate(presentation)
          controller.update(state: state, animated: false)
          content.layoutSubtreeIfNeeded()
          XCTAssertEqual(update.isHidden, !presentation.visible)
          XCTAssertEqual(update.button.isEnabled, presentation.visible && presentation.enabled)
          XCTAssertTrue(update.superview === parent, "The updater belongs to fixed chrome, not the sliding form")
          XCTAssertEqual(plus.frame, plusFrame)
          if presentation.visible {
            XCTAssertEqual(update.frame, slot)
            XCTAssertEqual(update.button.frame.size, CGSize(width: 24, height: 24))
            XCTAssertFalse(update.frame.intersects(plus.frame))
            XCTAssertFalse(update.frame.intersects(spaces.frame))
            let point = update.button.convert(.init(x: update.button.bounds.midX, y: update.button.bounds.midY), to: nil)
            let hit = content.hitTest(content.superview!.convert(point, from: nil))
            XCTAssertTrue(presentation.enabled ? hit === update.button : hit?.isDescendant(of: update) == true,
              "Input must reach the update button (or its busy spinner), not the form")
          }
          XCTAssertFalse(form.isHidden)
          XCTAssertEqual(form.draftId, draftID)
          XCTAssertEqual(form.nameField.stringValue, "Keep my draft")
        }
        intents.removeAll()
        update.button.sendAction(try XCTUnwrap(update.button.action), to: update.button.target)
        XCTAssertEqual(intents.count, 1)
        XCTAssertEqual(intents.first?["action"] as? String, "run-app-update")
        XCTAssertEqual(intents.first?["updateAction"] as? String, "install-update")
        XCTAssertFalse(update.isHidden, "Pending updates remain visible")
        XCTAssertFalse(update.button.isEnabled, "Pending updates cannot be invoked twice")
        form.cancelButton.sendAction(try XCTUnwrap(form.cancelButton.action), to: form.cancelButton.target)
        XCTAssertTrue(form.isHidden)
        XCTAssertFalse(update.isHidden)
        XCTAssertEqual(update.frame, slot)
        XCTAssertFalse(window.isVisible, "No real updater or user window is touched")
      }
    }
  }

  private final class Canvas: NSView {
    var dark = false
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
      NSColor(calibratedWhite: dark ? 0.18 : 0.92, alpha: 1).setFill()
      bounds.fill()
    }
  }

  func testOffscreenFooterRendering() throws {
    for (width, dark, restart) in [(328.0, false, false), (328.0, true, true), (220.0, false, false)] {
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: width, height: 160),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let canvas = Canvas(frame: .init(x: 0, y: 0, width: width, height: 160))
      canvas.dark = dark
      canvas.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
      window.contentView = canvas
      let footer = RadiusNativeSpacesLayout.footer(width: width, height: 160,
        addSpaceVisible: true, updateVisible: true, downloadsVisible: true)
      let control = RadiusNativeAppUpdateControl(frame: footer.update)
      let spaces = RadiusNativeSpacesView(frame: footer.spaces)
      let downloads = RadiusNativeDownloadsControlView(frame: footer.downloads)
      let plus = RadiusNativeAddSpaceButton(frame: footer.addSpace)
      for view in [control, spaces, downloads, plus] as [NSView] { canvas.addSubview(view) }
      control.update(.init(visible: true, enabled: true, label: restart ? "Restart" : "Update", tooltip: "Update Radius",
        action: restart ? .installUpdate : .downloadUpdate), dark: dark)
      spaces.update(spaces: [
        .init(id: "a", name: "Personal", color: "#79AEEB", active: true),
        .init(id: "b", name: "Work", color: "#999999", active: false),
      ], dark: dark)
      downloads.update(presentation: .init(visible: true), dark: dark)
      plus.update(dark: dark, creatingSpace: false, accent: .controlAccentColor, enabled: true)
      canvas.layoutSubtreeIfNeeded()
      XCTAssertFalse(window.isVisible, "Offscreen render must not appear on the desktop")
      if let directory = ProcessInfo.processInfo.environment["RADIUS_APP_UPDATE_IMAGES"] {
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(width * 2), pixelsHigh: 320,
          bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
          bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = canvas.bounds.size
        canvas.cacheDisplay(in: canvas.bounds, to: bitmap)
        try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to:
          URL(fileURLWithPath: directory).appendingPathComponent("footer-\(Int(width))-\(dark ? "dark" : "light").png"))
      }
    }
  }

  func testFooterPinsUpdateBottomLeftWithoutSuppressingTrailingDownloads() {
    for width: CGFloat in [180, 220, 260, 320, 360, 600] {
      for downloads in [false, true] {
        let footer = RadiusNativeSpacesLayout.footer(width: width, height: 700,
          addSpaceVisible: true, updateVisible: true, downloadsVisible: downloads)
        XCTAssertEqual(footer.update.minX, RadiusNativeSpacesLayout.edgeInset)
        XCTAssertEqual(700 - footer.update.maxY, RadiusNativeSpacesLayout.bottomInset)
        XCTAssertEqual(footer.spaces.midX, width / 2)
        XCTAssertEqual(footer.update.midY, footer.spaces.midY)
        XCTAssertFalse(footer.update.intersects(footer.spaces))
        XCTAssertFalse(footer.update.intersects(footer.addSpace))
        if downloads {
          XCTAssertEqual(footer.downloads.width, RadiusNativeSpacesLayout.utilityWidth)
          XCTAssertEqual(footer.addSpace.minX - footer.downloads.maxX, RadiusNativeSpacesLayout.utilityGap)
          XCTAssertFalse(footer.downloads.intersects(footer.update))
          XCTAssertFalse(footer.downloads.intersects(footer.spaces))
          XCTAssertFalse(footer.downloads.intersects(footer.addSpace))
        } else { XCTAssertEqual(footer.downloads.width, 0) }
        XCTAssertFalse(footer.spaces.intersects(footer.addSpace))
      }
    }
    let narrow = RadiusNativeSpacesLayout.footer(width: 220, height: 700, updateVisible: true, downloadsVisible: true)
    XCTAssertEqual(narrow.update.width, RadiusNativeSpacesLayout.utilityWidth)
    let wide = RadiusNativeSpacesLayout.footer(width: 340, height: 700, updateVisible: true, downloadsVisible: true)
    XCTAssertEqual(wide.update.width, narrow.update.width)
  }

  func testNativeButtonDispatchesCorrectActionAndPreservesAccessibleNameWhenCompact() {
    _ = NSApplication.shared
    let control = RadiusNativeAppUpdateControl(frame: .init(x: 0, y: 0, width: 86, height: 32))
    var actions: [RadiusNativeAppUpdateAction] = []
    control.onUpdate = { actions.append($0) }
    for dark in [false, true] {
      control.update(.init(visible: true, enabled: true, label: "Update", tooltip: "Update to nightly.5", action: .downloadUpdate), dark: dark)
      control.layoutSubtreeIfNeeded()
      XCTAssertFalse(control.isHidden)
      XCTAssertEqual(control.button.title, "")
      XCTAssertEqual(control.button.frame.size, CGSize(width: 24, height: 24))
      XCTAssertEqual(control.button.layer?.cornerRadius, 12)
      XCTAssertEqual(RadiusNativeTooltip.content(for: control.button)?.title, "Update to nightly.5")
      control.button.performClick(nil)
      XCTAssertEqual(actions.last, .downloadUpdate)
      XCTAssertFalse(control.button.isEnabled, "disable immediately until main acknowledges")

      control.frame.size.width = 32
      control.update(.init(visible: true, enabled: true, label: "Restart", tooltip: "Restart to install nightly.5", action: .installUpdate), dark: dark)
      control.layoutSubtreeIfNeeded()
      XCTAssertEqual(control.button.title, "")
      XCTAssertEqual(control.button.imagePosition, .imageOnly)
      XCTAssertEqual(control.button.accessibilityLabel(), "Restart Radius to update")
      control.button.performClick(nil)
      XCTAssertEqual(actions.last, .installUpdate)
      control.frame.size.width = 86
    }
    XCTAssertEqual(actions, [.downloadUpdate, .installUpdate, .downloadUpdate, .installUpdate])
  }

  func testBusyHiddenAndPendingButtonsCannotStartAnotherUpdate() {
    let control = RadiusNativeAppUpdateControl(frame: .init(x: 0, y: 0, width: 86, height: 32))
    var calls = 0
    control.onUpdate = { _ in calls += 1 }
    for (visible, enabled, pending) in [(false, true, false), (true, false, false), (true, true, true)] {
      control.update(.init(visible: visible, enabled: enabled, label: "Updating…", tooltip: "Downloading 43%", action: .downloadUpdate), dark: false, pending: pending)
      control.button.performClick(nil)
      XCTAssertFalse(control.button.isEnabled)
      XCTAssertEqual(calls, 0)
    }
  }

  func testPresentationRejectsUnsupportedUpdateActions() throws {
    let value = RadiusNativeAppUpdatePresentation(visible: true, enabled: true, label: "Restart", tooltip: "Ready", action: .installUpdate)
    let data = try JSONEncoder().encode(value)
    XCTAssertEqual(try JSONDecoder().decode(RadiusNativeAppUpdatePresentation.self, from: data), value)
    let invalid = String(decoding: data, as: UTF8.self).replacingOccurrences(of: "install-update", with: "unknown")
    XCTAssertThrowsError(try JSONDecoder().decode(RadiusNativeAppUpdatePresentation.self, from: Data(invalid.utf8)))
  }
}
