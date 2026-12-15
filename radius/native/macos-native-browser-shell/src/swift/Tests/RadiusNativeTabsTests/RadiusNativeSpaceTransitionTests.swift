import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSpaceTransitionTests: XCTestCase {
  private final class Time { var now = 0.0 }
  private final class Canvas: NSView { override var isFlipped: Bool { true } }
  private func canvas() -> NSView {
    let view = Canvas(frame: .init(x: 0, y: 0, width: 260, height: 700))
    view.wantsLayer = true; return view
  }
  private func page(in parent: NSView) -> RadiusNativeSpacePageView {
    let page = RadiusNativeSpacePageView(frame: parent.bounds)
    page.autoresizingMask = [.width, .height]
    parent.addSubview(page); page.layoutSubtreeIfNeeded()
    return page
  }
  private func fixture(_ body: (RadiusNativeSpaceTransition, Time, RadiusRowAnimationClock,
    NSView, NSView, RadiusNativeSpacePageView, RadiusNativeSpacePageView) throws -> Void) rethrows {
    let a = canvas(), b = canvas(), pa = page(in: a), pb = page(in: b)
    let time = Time(), clock = RadiusRowAnimationClock(now: { time.now }, automaticallyDriven: false)
    let transition = RadiusNativeSpaceTransition(clock: clock, isPresented: { _ in true })
    defer { pa.transitionOwner?.cancel(); pb.transitionOwner?.cancel(); transition.cancel() }
    try body(transition, time, clock, a, b, pa, pb)
  }

  func testPagesAreLiveOpaqueViewsAndHeaderFooterStayOutsideTheViewport() throws {
    try fixture { transition, _, _, a, b, pa, pb in
      let button = NSButton(frame: .init(x: 10, y: 130, width: 100, height: 30))
      pa.addSubview(button)
      XCTAssertTrue(transition.start(in: b, outgoing: pa, incoming: pb, direction: 1, reducedMotion: false))
      XCTAssertEqual(transition.surface.frame, .init(x: 0, y: 46, width: 260, height: 610))
      XCTAssertTrue(pa.isDescendant(of: transition.surface.track))
      XCTAssertTrue(pb.isDescendant(of: transition.surface.track))
      XCTAssertTrue(button.superview === pa, "Native rows are reused, never rasterized or rebuilt")
      XCTAssertEqual(pa.frame.origin, .init(x: 0, y: -46))
      XCTAssertEqual(pb.frame.origin, .init(x: 0, y: -46))
      XCTAssertEqual(pb.superview?.layer?.sublayerTransform.m41, 260)
      XCTAssertEqual(pa.alphaValue, 1); XCTAssertEqual(pb.alphaValue, 1)
      XCTAssertNil(transition.surface.hitTest(.init(x: 10, y: 100)))
      XCTAssertNil(pa.hitTest(.init(x: 10, y: 130)))
      XCTAssertFalse(transition.surface.isAccessibilityElement())
      let mask = try XCTUnwrap(pa.layer?.mask as? CAShapeLayer)
      XCTAssertEqual(mask.path?.boundingBox, .init(x: 0, y: 46, width: 260, height: 610))
      transition.cancel()
      XCTAssertTrue(pa.superview === a); XCTAssertTrue(pb.superview === b)
      XCTAssertEqual(pa.frame, a.bounds); XCTAssertEqual(pb.frame, b.bounds)
      XCTAssertEqual(pa.autoresizingMask, [.width, .height])
      XCTAssertTrue(button.superview === pa)
      XCTAssertNil(pa.transitionOwner); XCTAssertNil(pb.transitionOwner)
    }
  }

  func testFullWidthAppKitTranslationUsesSharedTimingWithoutOpacityAnimation() {
    fixture { transition, time, clock, _, b, pa, pb in
      transition.start(in: b, outgoing: pa, incoming: pb, direction: -1, reducedMotion: false)
      time.now = 0.01; clock.advance()
      XCTAssertTrue(transition.hasPresented); XCTAssertTrue(transition.isCompositing)
      XCTAssertEqual(RadiusNativeSpaceTransition.duration, 0.08, accuracy: 0.00001)
      XCTAssertEqual(transition.surface.track.frame.minX, 0)
      XCTAssertNil(transition.surface.track.layer?.animationKeys())
      time.now = 0.05; clock.advance()
      XCTAssertEqual(transition.position, -0.875, accuracy: 0.00001)
      XCTAssertEqual(transition.surface.track.frame.minX, 0, "No per-tick AppKit geometry invalidation")
      XCTAssertEqual(transition.surface.track.layer?.sublayerTransform.m41 ?? 0, 227.5, accuracy: 0.001)
      time.now = 0.09; clock.advance()
      XCTAssertFalse(transition.isAnimating); XCTAssertEqual(clock.activeCount, 0)
      XCTAssertEqual(transition.retainedPageCount, 0)
    }
  }

  func testLegacyLeasesSuppressHoverUntilRestoredGeometryAndPreservePriorEligibility() {
    fixture { transition, _, clock, a, b, pa, pb in
      pb.acceptsSpaceInput = false
      var eligibilityChanges: [Bool] = []
      var restored = false
      pa.onInputEligibilityChanged = { enabled in
        eligibilityChanges.append(enabled)
        if enabled {
          XCTAssertTrue(restored)
          XCTAssertTrue(pa.superview === a); XCTAssertTrue(pb.superview === b)
          XCTAssertEqual(pa.frame, a.bounds); XCTAssertEqual(pb.frame, b.bounds)
        }
      }
      pa.onRestore = {
        XCTAssertFalse(pa.acceptsSpaceInput)
        restored = true
      }
      XCTAssertTrue(transition.start(in: b, outgoing: pa, incoming: pb, direction: 1, reducedMotion: false))
      XCTAssertFalse(pa.acceptsSpaceInput); XCTAssertFalse(pb.acceptsSpaceInput)
      let reverse = RadiusNativeSpaceTransition(clock: clock, isPresented: { _ in true })
      XCTAssertTrue(reverse.start(in: a, outgoing: pb, incoming: pa, direction: -1, reducedMotion: false))
      XCTAssertEqual(eligibilityChanges, [false], "Reversal must not briefly re-enable tracking")
      reverse.cancel()
      XCTAssertEqual(eligibilityChanges, [false, true])
      XCTAssertFalse(pb.acceptsSpaceInput, "A previously inactive page stays inactive")
      pa.onInputEligibilityChanged = nil; pa.onRestore = nil
    }
  }

  func testReversalTransfersTheFlightAndRetracesItsVisiblePosition() {
    fixture { transition, time, clock, a, b, pa, pb in
      transition.start(in: b, outgoing: pa, incoming: pb, direction: 1, reducedMotion: false)
      time.now = 0.001; clock.advance()
      time.now = 0.021; clock.advance()
      let position = transition.visiblePosition, surface = transition.surface
      let reverse = RadiusNativeSpaceTransition(clock: clock, isPresented: { _ in true })
      defer { reverse.cancel() }
      XCTAssertTrue(reverse.start(in: a, outgoing: pb, incoming: pa, direction: -1, reducedMotion: false))
      XCTAssertTrue(reverse.surface === surface)
      XCTAssertEqual(reverse.visiblePosition, position)
      XCTAssertEqual(reverse.surface.track.layer?.sublayerTransform.m41 ?? 0, -position * 260, accuracy: 0.001)
      XCTAssertEqual(reverse.retainedPageCount, 2)
      XCTAssertFalse(transition.isAnimating); XCTAssertEqual(transition.retainedPageCount, 0)
      XCTAssertTrue(pa.transitionOwner === reverse); XCTAssertTrue(pb.transitionOwner === reverse)
      time.now = 0.022; clock.advance()
      time.now = 0.042; clock.advance()
      XCTAssertLessThan(reverse.position, position)
      reverse.cancel()
      XCTAssertTrue(pa.superview === a); XCTAssertTrue(pb.superview === b)
    }
  }

  func testRapidNewDestinationsHaveBoundedLeasesAndNoPageReplacement() {
    fixture { first, time, clock, a, b, pa, pb in
      first.start(in: b, outgoing: pa, incoming: pb, direction: 1, reducedMotion: false)
      time.now = 0.001; clock.advance(); time.now = 0.021; clock.advance()
      let c = canvas(), pc = page(in: c)
      let second = RadiusNativeSpaceTransition(clock: clock, isPresented: { _ in true })
      second.start(in: c, outgoing: pb, incoming: pc, direction: 1, reducedMotion: false)
      XCTAssertEqual(second.retainedPageCount, 3)
      XCTAssertEqual(pc.frame.minX, 0)
      XCTAssertEqual(pb.frame.minX, 0)
      XCTAssertEqual(pc.superview?.layer?.sublayerTransform.m41, 520)
      XCTAssertEqual(pb.superview?.layer?.sublayerTransform.m41, 260)
      time.now = 0.022; clock.advance(); time.now = 0.023; clock.advance()
      let d = canvas(), pd = page(in: d)
      let third = RadiusNativeSpaceTransition(clock: clock, isPresented: { _ in true })
      third.start(in: d, outgoing: pc, incoming: pd, direction: 1, reducedMotion: false)
      XCTAssertLessThanOrEqual(third.retainedPageCount, 3)
      XCTAssertTrue(pc.superview === c, "An obsolete offscreen destination is returned immediately")
      third.cancel()
      XCTAssertTrue(pa.superview === a); XCTAssertTrue(pb.superview === b)
      XCTAssertTrue(pc.superview === c); XCTAssertTrue(pd.superview === d)
      XCTAssertEqual(clock.activeCount, 0)
    }
  }

  func testOffscreenRowsStayWithTheirOwnerAndRestoreInOrder() {
    fixture { transition, _, _, a, b, pa, pb in
      let document = Canvas(frame: .init(x: 0, y: 88, width: 260, height: 6800))
      document.clipsToBounds = true
      pa.addSubview(document)
      let rows = (0..<200).map { index -> NSView in
        let row = NSView(frame: .init(x: 0, y: index * 34, width: 260, height: 34))
        document.addSubview(row); return row
      }
      let frames = rows.map(\.frame)
      transition.start(in: b, outgoing: pa, incoming: pb, direction: 1, reducedMotion: false)
      XCTAssertLessThan(document.subviews.count, 25)
      XCTAssertGreaterThan(transition.parkedViewCount, 175)
      XCTAssertTrue(rows.last!.isDescendant(of: a), "Offscreen rows don't cross profile windows")
      transition.cancel()
      XCTAssertEqual(document.subviews, rows)
      XCTAssertEqual(rows.map(\.frame), frames)
      XCTAssertTrue(rows.allSatisfy { !$0.isHidden })
      XCTAssertEqual(transition.parkedViewCount, 0)
    }
  }

  func testParkingRespectsTheScrolledViewportWithoutChangingScrollPosition() {
    fixture { transition, _, _, _, b, pa, pb in
      let scroll = NSScrollView(frame: .init(x: 0, y: 88, width: 260, height: 568))
      let document = Canvas(frame: .init(x: 0, y: 0, width: 260, height: 6800))
      scroll.documentView = document; pa.addSubview(scroll)
      let rows = (0..<200).map { index -> NSView in
        let row = NSView(frame: .init(x: 0, y: index * 34, width: 260, height: 34))
        document.addSubview(row); return row
      }
      scroll.contentView.scroll(to: .init(x: 0, y: 3400))
      let offset = scroll.contentView.bounds.origin
      transition.start(in: b, outgoing: pa, incoming: pb, direction: 1, reducedMotion: false)
      XCTAssertEqual(scroll.contentView.bounds.origin, offset)
      XCTAssertLessThan(document.subviews.count, 25)
      XCTAssertTrue(rows[105].superview === document)
      XCTAssertFalse(rows[0].superview === document)
      transition.cancel()
      XCTAssertEqual(scroll.contentView.bounds.origin, offset)
      XCTAssertEqual(document.subviews, rows)
    }
  }

  func testReducedMotionResizeAndTeardownReturnEveryLease() {
    fixture { transition, time, clock, a, b, pa, pb in
      XCTAssertFalse(transition.start(in: b, outgoing: pa, incoming: pb, direction: 1, reducedMotion: true))
      XCTAssertTrue(pa.superview === a)
      transition.start(in: b, outgoing: pa, incoming: pb, direction: 1, reducedMotion: false)
      b.setFrameSize(.init(width: 300, height: 700))
      time.now = 0.01; clock.advance()
      XCTAssertFalse(transition.isAnimating)
      XCTAssertTrue(pa.superview === a); XCTAssertTrue(pb.superview === b)
      transition.cancel(); transition.cancel()
      XCTAssertEqual(clock.activeCount, 0)
    }
  }

  func testHiddenPreparationDoesNotConsumeVisualDurationAndCallbacksHaveOneOwner() {
    let a = canvas(), b = canvas(), pa = page(in: a), pb = page(in: b)
    let time = Time(), clock = RadiusRowAnimationClock(now: { time.now }, automaticallyDriven: false)
    var visible = false, starts = 0, finishes = 0
    let transition = RadiusNativeSpaceTransition(clock: clock, isPresented: { _ in visible })
    transition.start(in: b, outgoing: pa, incoming: pb, direction: 1, reducedMotion: false,
      onStart: { starts += 1 }, onFinish: { finishes += 1 })
    time.now = 0.5; clock.advance()
    XCTAssertFalse(transition.hasPresented); XCTAssertEqual(transition.position, 0)
    XCTAssertEqual(starts, 0)
    visible = true; time.now = 1; clock.advance()
    XCTAssertEqual(starts, 1); XCTAssertEqual(transition.position, 0)
    time.now = 1.04; clock.advance()
    XCTAssertEqual(transition.position, 0.875, accuracy: 0.00001)
    visible = false; time.now = 1.05; clock.advance()
    XCTAssertEqual(finishes, 1)
    transition.cancel(); XCTAssertEqual(finishes, 1)
    XCTAssertTrue(pa.superview === a); XCTAssertTrue(pb.superview === b)
  }

  func testReturnedPagesAreAllRestoredBeforeReconciliationCallbacks() {
    fixture { transition, _, _, a, b, pa, pb in
      var calls = 0
      for page in [pa, pb] {
        page.onRestore = {
          XCTAssertNil(pa.transitionOwner); XCTAssertNil(pb.transitionOwner)
          XCTAssertTrue(pa.superview === a); XCTAssertTrue(pb.superview === b)
          calls += 1
        }
      }
      transition.start(in: b, outgoing: pa, incoming: pb, direction: 1, reducedMotion: false)
      // Teardown by either profile, including the hidden outgoing one, cancels
      // the shared lease rather than leaving an orphan in another window.
      pa.transitionOwner?.cancel()
      XCTAssertEqual(calls, 2)
      pa.onRestore = nil; pb.onRestore = nil
    }
  }

  func testTintUsesTheLiveGlassAndHoldsTheSourceUntilPresentation() throws {
    let a = RadiusNativeWindowBackdropView(frame: .init(x: 0, y: 0, width: 260, height: 700))
    let b = RadiusNativeWindowBackdropView(frame: a.bounds)
    a.updateTheme(.init(accentColor: .rgb255(220, 80, 90)), dark: false)
    b.updateTheme(.init(accentColor: .rgb255(80, 110, 230)), dark: false)
    let source = a.presentedTintColors, destination = b.presentedTintColors
    let glass = b.glassView.effectView
    b.prepareSpaceTint(from: source)
    XCTAssertEqual(b.presentedTintColors, source)
    b.applyEnvironment(active: true, reduceTransparency: false, increaseContrast: false)
    XCTAssertEqual(b.presentedTintColors, source, "Window activation cannot flash the destination tint before paging")
    b.updateSpaceTint(progress: 0.5)
    let tint = try XCTUnwrap(b.subviews.compactMap { $0.layer as? CAGradientLayer }.first)
    XCTAssertNotEqual(tint.colors as? [CGColor], source)
    XCTAssertNotEqual(tint.colors as? [CGColor], destination)
    XCTAssertNil(tint.animationKeys(), "Tint and page position share a single display clock")
    XCTAssertTrue(b.glassView.effectView === glass)
    b.finishSpaceTint()
    XCTAssertNil(tint.animationKeys())
    b.applyEnvironment(active: false, reduceTransparency: false, increaseContrast: false)
    XCTAssertEqual(b.presentedTintColors, destination)
    XCTAssertTrue(b.presentedTintColors.allSatisfy { $0.alpha <= 0.12 })
  }

  func testRealShellReconcilesUpdatesAndRestoresLeasesWhenEitherOwnerDetaches() throws {
    let windows = (0..<2).map { _ in
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 700),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      return window
    }
    defer { windows.forEach { $0.close() } }
    let suite = "RadiusLivePagerTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let controllers = windows.enumerated().map { index, window in
      let source = NSView(frame: window.contentView!.bounds)
      window.contentView!.addSubview(source)
      let controller = RadiusNativeBrowserShellController(sourceView: source,
        state: .init(shellId: "page-\(index)", activeTabId: index + 1,
          tabs: [.init(tabId: index + 1, title: "Original \(index)", active: true)]),
        intentHandler: { _ in }, geometryHandler: { _ in },
        sidebarPreferenceStore: .init(defaults: defaults))
      XCTAssertTrue(controller.attach())
      return controller
    }
    defer { controllers.forEach { $0.detach() } }
    @MainActor func descendants(_ view: NSView) -> [NSView] {
      view.subviews.flatMap { [$0] + descendants($0) }
    }
    let pages = try windows.map { window in
      try XCTUnwrap(descendants(window.contentView!).compactMap { $0 as? RadiusNativeSpacePageView }.first)
    }
    let homes = pages.map(\.superview)
    XCTAssertTrue(controllers[1].transitionSpace(from: controllers[0], direction: 1))
    XCTAssertTrue(pages[0].transitionOwner === pages[1].transitionOwner)
    controllers[1].update(state: .init(shellId: "page-1", activeTabId: 3,
      tabs: [.init(tabId: 2, title: "Updated"), .init(tabId: 3, title: "New tab", active: true)]), animated: false)
    XCTAssertNotNil(pages[1].transitionOwner, "Metadata updates must not snap the page animation")
    controllers[0].detach()
    XCTAssertNil(pages[0].transitionOwner); XCTAssertNil(pages[1].transitionOwner)
    XCTAssertTrue(pages[1].superview === homes[1])
    let labels = descendants(pages[1]).compactMap { ($0 as? RadiusNativeTabRowView)?.item.title }
    XCTAssertTrue(labels.contains("New tab"), "Latest destination state is reconciled after return")
    XCTAssertTrue(windows.allSatisfy { !$0.isVisible })
  }
}
