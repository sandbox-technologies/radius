import AppKit
import QuartzCore
import XCTest
@testable import RadiusNativeTabs

final class RadiusNativeTabFaviconTests: XCTestCase {
  func testImportedImageCornersMatchFallbackAtEverySizeWithoutClippingActivity() async throws {
    try await MainActor.run {
      let icon = RadiusNativeTabFaviconView(frame: .zero)
      icon.image = NSImage(size: CGSize(width: 32, height: 32))
      for size: CGFloat in [12, 16, 18, 24, 32] {
        icon.frame = CGRect(x: 0, y: 0, width: size, height: size)
        icon.layout()
        let image = try XCTUnwrap(icon.subviews.first as? NSImageView)
        XCTAssertTrue(image.layer?.masksToBounds == true)
        for dark in [false, true] { for active in [false, true] {
          XCTAssertEqual(image.layer?.cornerRadius,
            CGFloat(RadiusNativeFaviconFallbackResolver.resolve(active: active, dark: dark, containerSize: size).cornerRadius))
        }}
        XCTAssertFalse(icon.layer?.masksToBounds == true, "streaming dots are outside the image-only clip")
      }
    }
  }
  func testActivityMetadataDecodesAndOldSnapshotsStillDecode() throws {
    let decoder = JSONDecoder()
    let streaming = try decoder.decode(RadiusNativeTab.self,
      from: Data(#"{"tabId":1,"faviconStatus":"streaming","loading":false}"#.utf8))
    XCTAssertEqual(streaming.faviconStatus, .streaming)
    XCTAssertFalse(streaming.loading)
    XCTAssertEqual(try decoder.decode(RadiusNativeTab.self,
      from: JSONEncoder().encode(streaming)), streaming)
    XCTAssertNil(try decoder.decode(RadiusNativeTab.self, from: Data(#"{"tabId":1}"#.utf8)).faviconStatus)
  }

  func testActivityRotatesContinuouslyIndependentlyOfInteractionDuration() {
    let animation = RadiusNativeChatActivityMotion.animation(epoch: 10)
    XCTAssertEqual(animation.duration, 0.9)
    XCTAssertEqual(animation.beginTime, 10)
    XCTAssertEqual(animation.repeatCount, .infinity)
    XCTAssertEqual(animation.keyPath, "transform.rotation.z")
    XCTAssertEqual(animation.fromValue as? Int, 0)
    XCTAssertEqual(animation.toValue as? Double, Double.pi * 2)
  }

  /// Opt-in compositor smoke test; never opens a window on the user's display.
  /// Run through macos-virtual-display-lab's virtual-display-run.
  func testCompositorRotatesActivityOnAnIsolatedDisplay() async throws {
    let env = ProcessInfo.processInfo.environment
    guard let display = env["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init) else {
      throw XCTSkip("requires an isolated virtual-display lease")
    }
    try await MainActor.run {
      guard let screen = NSScreen.screens.first(where: {
        ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == display
      }) else { return XCTFail("leased display is missing") }
      XCTAssertNotEqual(screen, NSScreen.screens.first, "must not use the user's primary display")
      let expected = CGRect(
        x: Double(env["CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_X"]!)!,
        y: Double(env["CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_Y"]!)!,
        width: Double(env["CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_WIDTH"]!)!,
        height: Double(env["CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_HEIGHT"]!)!)
      XCTAssertEqual(screen.frame, expected)
      guard screen.frame == expected, screen != NSScreen.screens.first else { return }
      _ = NSApplication.shared
      let window = NSWindow(contentRect: CGRect(x: screen.frame.minX + 40,
        y: screen.frame.minY + 40, width: 320, height: 120),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      guard screen.frame.contains(window.frame) else { return XCTFail("window escaped the lease") }
      let icon = RadiusNativeChatActivityView(frame: CGRect(x: 32, y: 32, width: 48, height: 48))
      window.contentView!.addSubview(icon)
      icon.setActivity(.streaming, dark: false)
      window.orderFrontRegardless()
      NSApplication.shared.unhideWithoutActivation()
      func pump(_ seconds: TimeInterval) {
        RunLoop.current.run(until: Date().addingTimeInterval(seconds))
      }
      let visibilityDeadline = Date().addingTimeInterval(3)
      while !window.occlusionState.contains(.visible), Date() < visibilityDeadline { pump(0.02) }
      XCTAssertTrue(window.isVisible)
      XCTAssertTrue(window.occlusionState.contains(.visible))
      let ring = try activityLayer(in: icon)
      if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
        XCTAssertTrue(icon.isAnimating, "showing the window starts activity without a metadata update")
        let start = try XCTUnwrap(ring.animation(forKey: RadiusNativeChatActivityMotion.animationKey)).beginTime
        var positions: [CGFloat] = []
        for index in 0..<12 {
          icon.setActivity(.streaming, dark: false)
          pump(0.06)
          positions.append(ring.presentation()?.transform.m11 ?? 0)
          XCTAssertEqual(ring.animation(forKey: RadiusNativeChatActivityMotion.animationKey)?.beginTime, start)
          if let directory = env["RADIUS_CHAT_FAVICON_CAPTURE_DIR"], [2, 7].contains(index) {
            try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
            let capture = Process()
            capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            capture.arguments = ["-x", "-o", "-l", String(window.windowNumber), "\(directory)/frame-\(index).png"]
            try capture.run()
            capture.waitUntilExit()
            XCTAssertEqual(capture.terminationStatus, 0)
          }
        }
        XCTAssertGreaterThan((positions.max() ?? 0) - (positions.min() ?? 0), 1,
          "the compositor must actually rotate the ring across frames")
        print("chat activity compositor rotation samples: \(positions)")
      }
      icon.isHidden = true
      pump(0.04)
      XCTAssertFalse(icon.isAnimating)
      icon.isHidden = false
      pump(0.04)
      XCTAssertEqual(icon.isAnimating, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
      icon.setActivity(.streaming, dark: true, reducedMotion: true)
      pump(0.04)
      XCTAssertFalse(icon.isAnimating)
      icon.setActivity(.done, dark: true)
      XCTAssertFalse(icon.isStreaming)
      XCTAssertFalse(icon.isAnimating)
      icon.setActivity(.streaming, dark: false)
      pump(0.04)
      window.orderOut(nil)
      pump(0.04)
      XCTAssertFalse(icon.isAnimating, "ordering the window out must stop activity")
    }
  }

  @MainActor
  private func activityLayer(in icon: RadiusNativeChatActivityView) throws -> CAShapeLayer {
    try XCTUnwrap(icon.layer?.sublayers?.first {
      $0.name == RadiusNativeChatActivityMotion.animationKey
    } as? CAShapeLayer)
  }

  func testLayerLifecycleDoesNotRestartOnMetadataRefreshAndStopsWhenFinishedHiddenOrReduced() async throws {
    try await MainActor.run {
      let icon = RadiusNativeChatActivityView(frame: CGRect(x: 0, y: 0, width: 16, height: 16))
      icon.setActivity(.streaming, dark: false)
      icon.layoutSubtreeIfNeeded()
      XCTAssertTrue(icon.isStreaming)
      XCTAssertFalse(icon.isAnimating, "detached views must not animate")
      XCTAssertNil(icon.hitTest(.zero), "activity must not intercept tab clicks or drags")
      icon.synchronizeAnimation(presented: true)
      XCTAssertEqual(icon.isAnimating, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
      let ring = try activityLayer(in: icon)
      let start = ring.animation(forKey: RadiusNativeChatActivityMotion.animationKey)?.beginTime
      for _ in 0..<100 { icon.synchronizeAnimation(presented: true) }
      XCTAssertEqual(ring.animation(forKey: RadiusNativeChatActivityMotion.animationKey)?.beginTime, start)
      icon.synchronizeAnimation(presented: false)
      XCTAssertFalse(icon.isAnimating)
      icon.setActivity(.streaming, dark: true, reducedMotion: true)
      icon.synchronizeAnimation(presented: true)
      XCTAssertTrue(icon.isStreaming, "Reduce Motion retains a static activity indicator")
      XCTAssertFalse(icon.isAnimating)
      XCTAssertNil(ring.fillColor)
      XCTAssertEqual(ring.strokeColor, NSColor.white.withAlphaComponent(0.65).cgColor)
      icon.setActivity(.done, dark: true)
      icon.synchronizeAnimation(presented: true)
      XCTAssertFalse(icon.isStreaming)
      XCTAssertFalse(icon.isAnimating)
      XCTAssertTrue(ring.isHidden)
      icon.setActivity(nil, dark: false)
      XCTAssertFalse(icon.isAnimating)
    }
  }

  @MainActor
  private func activityViews(in view: NSView) -> [RadiusNativeChatActivityView] {
    view.subviews.flatMap { child in
      (child as? RadiusNativeChatActivityView).map { [$0] } ?? activityViews(in: child)
    }
  }

  func testOrdinaryPinnedGroupedAndSplitRowsKeepFaviconsAndUseTrailingActivity() async throws {
    try await MainActor.run {
      let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 360, height: 184),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let host = try XCTUnwrap(window.contentView)
      let hover = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero,
        modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil,
        eventNumber: 1, trackingNumber: 1, userData: nil))
      for pinned in [false, true] {
        for grouped in [false, true] {
          let item = RadiusTabPresentationItem(id: "tab:1", kind: pinned ? .pinnedTab : .tab,
            tabIds: [1], groupId: grouped ? "group" : nil, title: "Working",
            active: true, pinned: pinned, collapsed: false,
            frame: CGRect(x: 0, y: 0, width: pinned ? 72 : 240, height: 34))
          let row = RadiusNativeTabRowView(item: item)
          host.addSubview(row)
          defer { row.removeFromSuperview() }
          row.applyPresentation(item: item,
            tab: .init(tabId: 1, title: "Working", faviconStatus: .streaming), group: nil,
            accentColor: .systemBlue, dark: false, metrics: .radiusDefaults,
            visualStyle: .radiusDefaults, motion: .radiusDefaults)
          row.layoutSubtreeIfNeeded()
          let favicon = try XCTUnwrap(row.subviews.compactMap { $0 as? RadiusNativeTabFaviconView }.first)
          let spinner = try XCTUnwrap(activityViews(in: row).first)
          let closeButton = row.subviews.compactMap { $0 as? RadiusNativeTabChromeButton }.first
          XCTAssertTrue(spinner.isStreaming)
          XCTAssertFalse(favicon.isHidden)
          XCTAssertNotNil(favicon.image)
          if pinned { XCTAssertNil(closeButton) }
          row.shortcutNumber = 1
          XCTAssertTrue(spinner.isHidden, "the nightly shortcut badge takes the trailing slot while Command is held")
          row.shortcutNumber = nil
          XCTAssertFalse(spinner.isHidden)
          XCTAssertTrue(spinner.isStreaming)
          if !pinned {
            let close = try XCTUnwrap(closeButton)
            XCTAssertEqual(spinner.frame, close.frame)
            row.reconcilePointerHover(at: CGPoint(x: 20, y: 20))
            XCTAssertFalse(close.isHidden)
            XCTAssertTrue(row.hitTest(CGPoint(x: spinner.frame.midX, y: spinner.frame.midY)) === close)
            let closeFrame = close.frame
            let closeGlyph = try XCTUnwrap(close.layer?.sublayers?.compactMap { $0 as? CAShapeLayer }.first)
            XCTAssertTrue(closeGlyph.isHidden)
            close.mouseEntered(with: hover)
            XCTAssertTrue(spinner.isHidden, "hovering the running indicator exposes close")
            XCTAssertFalse(closeGlyph.isHidden)
            XCTAssertTrue(close.isEnabled)
            XCTAssertEqual(close.frame, closeFrame, "hover preserves the click target")
            var closedTab: Int?
            row.onClose = { closedTab = $0.tabIds.first }
            close.performClick(nil)
            XCTAssertEqual(closedTab, 1)
            close.mouseExited(with: hover)
            XCTAssertFalse(spinner.isHidden)
            window.makeFirstResponder(close)
            XCTAssertTrue(spinner.isHidden, "keyboard focus exposes close too")
            window.makeFirstResponder(nil)
            XCTAssertFalse(spinner.isHidden)
          }
          row.applyPresentation(item: item,
            tab: .init(tabId: 1, title: "Working", faviconStatus: .done), group: nil,
            accentColor: .systemBlue, dark: false, metrics: .radiusDefaults,
            visualStyle: .radiusDefaults, motion: .radiusDefaults)
          XCTAssertFalse(spinner.isStreaming)
          XCTAssertTrue(spinner.isHidden)
          if !pinned { XCTAssertFalse(try XCTUnwrap(closeButton).isHidden, "completion restores the hovered close button") }
        }
      }
      let segments: [RadiusTabSegmentPresentation] = [
        .init(id: "cell:1", tabId: 1, title: "Working", active: false,
          loading: false, audible: false, muted: false, favicons: [], faviconStatus: .streaming),
        .init(id: "cell:2", tabId: 2, title: "Finished", active: true,
          loading: false, audible: false, muted: false, favicons: [], faviconStatus: .done),
      ]
      let item = RadiusTabPresentationItem(id: "split", kind: .tab, tabIds: [1, 2],
        groupId: nil, title: "Working", active: true, pinned: false, collapsed: false,
        segments: segments, frame: CGRect(x: 0, y: 0, width: 280, height: 34))
      let row = RadiusNativeTabRowView(item: item)
      host.addSubview(row)
      row.layoutSubtreeIfNeeded()
      XCTAssertEqual(activityViews(in: row).filter(\.isStreaming).count, 1)
      let segment = try XCTUnwrap(row.subviews.first {
        activityViews(in: $0).contains(where: \.isStreaming)
      })
      let segmentClose = try XCTUnwrap(segment.subviews.compactMap { $0 as? RadiusNativeTabChromeButton }.first)
      let segmentActivity = try XCTUnwrap(activityViews(in: segment).first)
      segmentClose.mouseEntered(with: hover)
      XCTAssertTrue(segmentActivity.isHidden)
      var closedSegment: Int?
      row.onCloseSplitSegment = { closedSegment = $0.tabId }
      segmentClose.performClick(nil)
      XCTAssertEqual(closedSegment, 1)
      segmentClose.mouseExited(with: hover)
      XCTAssertFalse(segmentActivity.isHidden)
      row.removeFromSuperview()
      let header = RadiusNativeSplitTitleHeader(frame: item.frame)
      host.addSubview(header)
      header.update(tab: .init(tabId: 1, title: "Working", faviconStatus: .streaming),
        cellId: "cell:1", dark: false, splitEnabled: true, closeEnabled: true)
      header.layoutSubtreeIfNeeded()
      XCTAssertTrue(header.activityView.isStreaming)
      XCTAssertEqual(header.activityView.frame, header.closeButton.frame)
      XCTAssertFalse(header.closeButton.isHidden)
      XCTAssertNil(header.closeButton.image)
      header.closeButton.mouseEntered(with: hover)
      XCTAssertTrue(header.activityView.isHidden)
      XCTAssertNotNil(header.closeButton.image)
      var headerAction: RadiusNativeSplitTitleHeader.Action?
      header.onAction = { headerAction = $0 }
      header.closeButton.performClick(nil)
      XCTAssertEqual(headerAction, .close)
      header.closeButton.mouseExited(with: hover)
      XCTAssertFalse(header.activityView.isHidden)
      XCTAssertNil(header.closeButton.image)
      XCTAssertFalse(header.favicon.isHidden)
      header.update(tab: .init(tabId: 1, title: "Finished", faviconStatus: .done),
        cellId: "cell:1", dark: false, splitEnabled: true, closeEnabled: true)
      XCTAssertFalse(header.activityView.isStreaming)
      XCTAssertFalse(header.closeButton.isHidden)
    }
  }
}
