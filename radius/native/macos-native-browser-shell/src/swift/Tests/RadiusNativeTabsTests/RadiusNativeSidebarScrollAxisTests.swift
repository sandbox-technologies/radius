import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
func sidebarTrackpadEvent(x: Int32, y: Int32 = 0, phase: NSEvent.Phase,
  momentum: NSEvent.Phase = [], window: NSWindow) throws -> NSEvent {
  let cg = try XCTUnwrap(CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
    wheel1: y, wheel2: x, wheel3: 0))
  // CoreGraphics phases are NOT NSEvent.Phase raw values (changed=2 vs 4,
  // ended=4 vs 8). Incorrect conversion silently ends the gesture early.
  let phases: [UInt: CGScrollPhase] = [
    NSEvent.Phase.began.rawValue: .began, NSEvent.Phase.changed.rawValue: .changed,
    NSEvent.Phase.ended.rawValue: .ended, NSEvent.Phase.cancelled.rawValue: .cancelled,
    NSEvent.Phase.mayBegin.rawValue: .mayBegin,
  ]
  // kCGMomentumScrollPhaseBegin / Continue / End in CGEventTypes.h.
  let momentumPhases: [UInt: Int64] = [
    NSEvent.Phase.began.rawValue: 1, NSEvent.Phase.changed.rawValue: 2, NSEvent.Phase.ended.rawValue: 3,
  ]
  cg.setIntegerValueField(.scrollWheelEventScrollPhase, value: Int64(phases[phase.rawValue]?.rawValue ?? 0))
  cg.setIntegerValueField(.scrollWheelEventMomentumPhase, value: momentumPhases[momentum.rawValue] ?? 0)
  cg.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(window.windowNumber))
  cg.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(window.windowNumber))
  let event = try XCTUnwrap(NSEvent(cgEvent: cg))
  XCTAssertEqual(event.phase, phase)
  XCTAssertEqual(event.momentumPhase, momentum)
  return event
}

@MainActor
final class RadiusNativeSidebarScrollAxisTests: XCTestCase {
  private func withSidebar(presented: Bool = false,
    _ body: @MainActor (RadiusNativeShellScrollView, RadiusNativeShellClipView) throws -> Void) throws {
    _ = NSApplication.shared
    var origin = CGPoint.zero
    if presented {
      guard let id = ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init),
        let screen = NSScreen.screens.first(where: {
          ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == id
        }) else { throw XCTSkip("Use macos-virtual-display-lab for the live AppKit scroll test") }
      origin = .init(x: screen.frame.minX + 40, y: screen.frame.minY + 40)
    }
    let window = NSPanel(contentRect: .init(origin: origin, size: .init(width: 1000, height: 700)),
      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let canvas = try XCTUnwrap(window.contentView)
    let suite = "SidebarScrollAxis.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    let controller = RadiusNativeBrowserShellController(sourceView: canvas,
      state: .init(shellId: suite, activeTabId: 1, sidebarWidth: 300,
        tabs: (1...50).map { .init(tabId: $0, title: "Tab \($0)", url: "about:blank", active: $0 == 1) }),
      intentHandler: { _ in }, sidebarPreferenceStore: .init(defaults: defaults))
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    if presented { window.orderFront(nil) }
    canvas.layoutSubtreeIfNeeded()
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    let scroll = try XCTUnwrap(descendants(canvas).compactMap { $0 as? RadiusNativeShellScrollView }
      .first { $0.documentView is RadiusNativeShellDocumentView })
    let clip = try XCTUnwrap(scroll.contentView as? RadiusNativeShellClipView)
    defer { controller.detach(); window.close(); defaults.removePersistentDomain(forName: suite) }
    try body(scroll, clip)
    if !presented { XCTAssertFalse(window.isVisible) }
    XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
  }

  func testTabListHasNoHorizontalElasticityButKeepsNativeVerticalScrolling() throws {
    XCTAssertFalse(RadiusNativeShellScrollView.isCompatibleWithResponsiveScrolling,
      "The native pager and tab scroller must share main-thread gesture ownership")
    try withSidebar { scroll, clip in
      XCTAssertFalse(scroll.hasHorizontalScroller)
      XCTAssertEqual(scroll.horizontalScrollElasticity, .none,
        "Undecided/cancelled gestures and a single Space must not rubber-band tab rows")
      XCTAssertFalse(scroll.hasVerticalScroller)
      XCTAssertNotEqual(scroll.verticalScrollElasticity, .none)
      XCTAssertGreaterThan(try XCTUnwrap(scroll.documentView).bounds.height, clip.bounds.height)
      clip.scroll(to: clip.constrainBoundsRect(clip.bounds.offsetBy(dx: 0, dy: 120)).origin)
      XCTAssertEqual(clip.bounds.minY, 120, accuracy: 0.001)
    }
  }

  func testHorizontalOriginStaysPinnedAcrossDocumentWidthChangesAndScrollRestore() throws {
    try withSidebar { scroll, clip in
      let document = try XCTUnwrap(scroll.documentView)
      // A legacy scrollbar, a retained page resize, or a resize animation can
      // briefly make the document wider than its viewport. It is still a list,
      // not horizontal content; only the whole-space pager owns that axis.
      for extraWidth: CGFloat in [0, 15, 100] {
        document.setFrameSize(.init(width: clip.bounds.width + extraWidth, height: 2000))
        for x: CGFloat in [-100, -4, 4, 15, 100] {
          let constrained = clip.constrainBoundsRect(.init(origin: .init(x: x, y: 120), size: clip.bounds.size))
          XCTAssertEqual(constrained.minX, 0, "width delta \(extraWidth), requested x \(x)")
          XCTAssertEqual(constrained.minY, 120, accuracy: 0.001)
          clip.scroll(to: constrained.origin)
          XCTAssertEqual(clip.bounds.minX, 0)
        }
      }
    }
  }

  func testTabsHeaderScrollsAwayAndReturnsWithItsControls() throws {
    try withSidebar { scroll, clip in
      let document = try XCTUnwrap(scroll.documentView)
      func descendants(_ view: NSView) -> [NSView] {
        view.subviews.flatMap { [$0] + descendants($0) }
      }
      let clear = try XCTUnwrap(descendants(document).first {
        $0.accessibilityIdentifier() == "radius.native-shell.clear-tabs"
      } as? NSButton)
      let header = try XCTUnwrap(clear.superview)
      XCTAssertTrue(header.superview === document)
      clip.scroll(to: .zero)
      XCTAssertTrue(header.frame.intersects(clip.documentVisibleRect))
      clip.scroll(to: .init(x: 0, y: header.frame.maxY + 1))
      scroll.reflectScrolledClipView(clip)
      XCTAssertLessThan(header.frame.maxY, clip.documentVisibleRect.minY)
      clip.scroll(to: .zero)
      XCTAssertTrue(header.frame.intersects(clip.documentVisibleRect))
    }
  }

  func testRealTrackpadDeltasNeverTranslateRowsAndVerticalInputStillScrolls() throws {
    try withSidebar(presented: true) { scroll, clip in
      let document = try XCTUnwrap(scroll.documentView)
      document.setFrameSize(.init(width: clip.bounds.width + 40, height: 2000))
      var horizontalOrigins: [CGFloat] = []
      clip.postsBoundsChangedNotifications = true
      let recordOrigin: @MainActor @Sendable () -> Void = { horizontalOrigins.append(clip.bounds.minX) }
      let observer = NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification,
        object: clip, queue: nil) { _ in
          MainActor.assumeIsolated { recordOrigin() }
        }
      defer { NotificationCenter.default.removeObserver(observer) }
      @MainActor func send(_ x: Int32, _ y: Int32, phase: NSEvent.Phase, momentum: NSEvent.Phase = []) throws {
        scroll.scrollWheel(with: try sidebarTrackpadEvent(x: x, y: y, phase: phase, momentum: momentum,
          window: XCTUnwrap(scroll.window)))
        RunLoop.current.run(until: Date().addingTimeInterval(0.01))
      }
      // These can reach NSScrollView when no neighboring Space exists or the
      // whole-space recognizer is otherwise unavailable.
      try send(-4, 0, phase: .began)
      try send(-20, 0, phase: .changed)
      try send(0, 0, phase: .ended)
      try send(-50, 0, phase: [], momentum: .began)
      try send(0, 0, phase: [], momentum: .ended)
      XCTAssertEqual(clip.bounds.minX, 0)
      let beforeY = clip.bounds.minY
      try send(-2, -60, phase: .began)
      try send(-4, -60, phase: .changed)
      try send(0, 0, phase: .ended)
      XCTAssertGreaterThan(clip.bounds.minY, beforeY)
      XCTAssertFalse(horizontalOrigins.isEmpty, "Prove actual native scrolling occurred")
      XCTAssertTrue(horizontalOrigins.allSatisfy { $0 == 0 }, "A single sideways frame is a failure: \(horizontalOrigins)")
    }
  }
}
