import AppKit
import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser
@testable import RadiusNativeTabs

@MainActor private final class HoverHarness {
  var now: TimeInterval = 0
  var pending: [UUID: (TimeInterval, @MainActor () -> Void)] = [:]
  var source: RadiusNativeHoverSource
  var valid = true, canShow = true
  var shows: [(String, RadiusNativeTabHoverCardRequest)] = []
  var dismissed: [String] = []
  var events: ((RadiusNativeTabHoverCardEvent) -> Void)?
  var errors: [any Error] = []
  var actions: [(RadiusNativeHoverAction, RadiusNativeHoverContext)] = []
  var prepareCount = 0
  var prepare: ((RadiusNativeHoverContext) async throws -> RadiusNativeHoverDetails)?
  lazy var controller = RadiusNativeHoverController(
    services: .init(prepare: { [unowned self] context in
      prepareCount += 1
      if let prepare { return try await prepare(context) }
      return details(context)
    }, perform: { [unowned self] action, context in actions.append((action, context)) }),
    scheduler: .init(now: { [unowned self] in now }, after: { [unowned self] delay, callback in
      let id = UUID()
      pending[id] = (now + delay, callback)
      return { [weak self] in self?.pending.removeValue(forKey: id) }
    }),
    isCurrent: { [unowned self] in valid && $0 == source },
    show: { [unowned self] id, request, callback in
      shows.append((id,request)); events = callback; return canShow
    }, dismiss: { [unowned self] in dismissed.append($0) },
    report: { [unowned self] _, error in errors.append(error) })

  init(source: RadiusNativeHoverSource) { self.source = source }
  func details(_ context: RadiusNativeHoverContext) -> RadiusNativeHoverDetails {
    .init(items: Dictionary(uniqueKeysWithValues: context.previewTabIDs.map {
      ($0, .init(title: "Tab \($0)", subtitle: "fixture.test"))
    }), bookmarkFilled: true, showBookmarkAction: true)
  }
  func advance(_ delta: TimeInterval) {
    now += delta
    while let next = pending.first(where: { $0.value.0 <= now }) {
      pending.removeValue(forKey: next.key)
      next.value.1()
    }
  }
  func settle() async { for _ in 0..<30 { await Task.yield() } }
  func waitFor(_ message: String, file: StaticString = #filePath, line: UInt = #line,
               _ condition: () -> Bool) async throws {
    struct DeadlineExceeded: Error {}
    let clock = ContinuousClock(), deadline = ContinuousClock.now.advanced(by: .seconds(2))
    while !condition() {
      guard clock.now < deadline else {
        XCTFail(message, file: file, line: line)
        throw DeadlineExceeded()
      }
      try await Task.sleep(for: .milliseconds(1))
    }
  }
  func show() async {
    controller.enter(source); advance(0.5); await settle()
  }
  func event(_ action: String, button: String? = nil) {
    events?(.init(action: action, buttonId: button, anchorRect: .init(x: 30,y: 50,width: 40,height: 30)))
  }
}

@MainActor final class NativeBrowserHoverTests: XCTestCase {
  private func make() async throws -> HoverHarness {
    let fake = FakeBrowser()
    fake.state.tab_count = 2
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView,
      api: FakeBrowser.addingLayout(FakeBrowser.navigationCommandAPI))
    defer { try? client.close() }
    let observed = try await client.readWindowObservation()
    return HoverHarness(source: try .make(tabID: 100, observation: observed,
      anchor: .init(x: 8,y: 90,width: 200,height: 32),
      envelope: .init(sourceRevision: 1,sourceNativeRevision: 1,sourceNativeLayoutRevision: 1,shellId: "hover")))
  }

  func testColdDelayRepeatedEntryAndNoIdleWork() async throws {
    let h = try await make()
    h.controller.enter(h.source); h.advance(0.49); await h.settle()
    XCTAssertEqual(h.prepareCount,0); XCTAssertTrue(h.shows.isEmpty)
    h.controller.enter(h.source); h.advance(0.011); await h.settle()
    XCTAssertEqual(h.shows.count,1); XCTAssertTrue(h.controller.isPresented)
    XCTAssertTrue(h.pending.isEmpty)
    h.advance(100); await h.settle()
    XCTAssertEqual(h.shows.count,1)
    await h.controller.shutdown()
  }

  func testColdLeaveCancelsPreparationAndDoesNotCreateWarmWindow() async throws {
    let h = try await make()
    h.controller.enter(h.source); h.advance(0.2); h.controller.leave(100)
    h.advance(0.4); await h.settle()
    XCTAssertTrue(h.shows.isEmpty); XCTAssertEqual(h.prepareCount,0)
    h.controller.enter(h.source); h.advance(0.35); await h.settle()
    XCTAssertTrue(h.shows.isEmpty)
    h.advance(0.16); await h.settle(); XCTAssertEqual(h.shows.count,1)
    await h.controller.shutdown()
  }

  func testCardHandoffGraceAndWarmExpiry() async throws {
    let h = try await make(); await h.show()
    h.controller.leave(999); h.advance(0.2)
    XCTAssertTrue(h.controller.isPresented)
    h.controller.leave(100); h.advance(0.139)
    XCTAssertTrue(h.controller.isPresented)
    h.event("card-hover-enter"); h.advance(1)
    XCTAssertTrue(h.controller.isPresented)
    h.event("card-hover-leave")
    XCTAssertFalse(h.controller.isPresented); XCTAssertEqual(h.dismissed.count,1)
    h.advance(0.3); h.controller.enter(h.source); h.advance(0); await h.settle()
    XCTAssertEqual(h.shows.count,2)
    h.controller.hide(); h.advance(0.351); h.controller.enter(h.source)
    h.advance(0.49); await h.settle(); XCTAssertEqual(h.shows.count,2)
    h.advance(0.011); await h.settle(); XCTAssertEqual(h.shows.count,3)
    await h.controller.shutdown()
  }

  func testLeaveGraceExpiryAndReentryCancelHide() async throws {
    let h = try await make(); await h.show()
    h.controller.leave(100); h.advance(0.1); h.controller.enter(h.source)
    h.advance(0.1); XCTAssertTrue(h.controller.isPresented)
    h.controller.leave(100); h.advance(0.141)
    XCTAssertFalse(h.controller.isPresented); XCTAssertEqual(h.dismissed.count,1)
    await h.controller.shutdown()
  }

  func testActivationDismissesImmediatelyAndResetsTheWarmDwell() async throws {
    for alreadyHidden in [false, true] {
      let h = try await make(); await h.show()
      h.event("button-hover-enter", button: "split")
      h.controller.leave(100)
      if alreadyHidden { h.controller.hide() }
      h.controller.hide(resetDelay: true)
      XCTAssertFalse(h.controller.isPresented)
      XCTAssertNil(h.controller.targetID)
      XCTAssertEqual(h.dismissed.count, 1)
      XCTAssertTrue(h.pending.isEmpty)
      h.controller.enter(h.source)
      h.advance(0.499); await h.settle()
      XCTAssertEqual(h.shows.count, 1)
      h.advance(0.002); await h.settle()
      XCTAssertEqual(h.shows.count, 2)
      XCTAssertTrue(h.actions.isEmpty, "Cancelled split dwell cannot dispatch after activation")
      await h.controller.shutdown()
    }
  }

  func testCancelledAsyncDataCannotResurrectPanel() async throws {
    let h = try await make()
    var reply: CheckedContinuation<RadiusNativeHoverDetails,Never>?
    h.prepare = { _ in await withCheckedContinuation { reply = $0 } }
    h.controller.enter(h.source); h.advance(0.5); await h.settle()
    XCTAssertNotNil(reply)
    h.controller.hide()
    reply?.resume(returning: h.details(h.source.context)); await h.settle()
    XCTAssertTrue(h.shows.isEmpty); XCTAssertNil(h.controller.targetID)
    XCTAssertTrue(h.errors.isEmpty)
    await h.controller.shutdown()
  }

  func testReplacementIgnoresOldPanelEventsAndOwnsCurrentContext() async throws {
    let h = try await make(); await h.show()
    let oldEvents = h.events
    h.source = try .make(tabID: 101, observation: h.source.context.observation,
      anchor: .init(x: 8,y: 130,width: 200,height: 32), envelope: h.source.envelope)
    h.controller.enter(h.source); h.advance(0); await h.settle()
    XCTAssertEqual(h.shows.count,2)
    oldEvents?(.init(action: "button-click",buttonId: "pin",anchorRect: nil))
    await h.settle(); XCTAssertTrue(h.actions.isEmpty)
    h.event("button-click",button: "pin"); await h.settle()
    XCTAssertEqual(h.actions.count,1)
    XCTAssertEqual(h.actions[0].1.tabID,101)
    XCTAssertEqual(h.actions[0].0,.setPinned(true))
    XCTAssertFalse(h.controller.isPresented)
    await h.controller.shutdown()
  }

  func testSplitDwellCancellationAndExactScreenAnchor() async throws {
    let h = try await make(); await h.show()
    h.event("button-hover-enter",button: "split"); h.advance(0.64)
    XCTAssertTrue(h.actions.isEmpty)
    h.event("button-hover-leave",button: "split"); h.advance(0.02); await h.settle()
    XCTAssertTrue(h.actions.isEmpty)
    h.event("button-hover-enter",button: "split"); h.advance(0.651); await h.settle()
    XCTAssertEqual(h.actions.count,1)
    XCTAssertEqual(h.actions[0].0,.showSplitMenu(anchorInScreen: .init(x: 30,y: 50,width: 40,height: 30)))
    XCTAssertEqual(h.actions[0].1,h.source.context)
    await h.controller.shutdown()
  }

  func testStaleActionAndShowFailureCannotClaimSuccess() async throws {
    let h = try await make(); await h.show()
    h.valid = false; h.event("button-click",button: "comment"); await h.settle()
    XCTAssertTrue(h.actions.isEmpty); XCTAssertFalse(h.controller.isPresented)
    h.valid = true; h.canShow = false
    h.controller.enter(h.source); h.advance(0); await h.settle()
    XCTAssertFalse(h.controller.isPresented)
    XCTAssertEqual(h.errors.first as? RadiusNativeHoverError,.presentationFailed)
    await h.controller.shutdown()
  }

  func testRefreshKeepsColdDeadlineAndRemovalCancels() async throws {
    let h = try await make()
    h.controller.enter(h.source); h.advance(0.3)
    h.source = .init(context: h.source.context,anchor: h.source.anchor.offsetBy(dx: 4,dy: 0),envelope: h.source.envelope)
    h.controller.refresh(h.source); h.advance(0.201); await h.settle()
    XCTAssertEqual(h.shows.count,1)
    XCTAssertEqual(h.shows[0].1.anchorRect.x,12)
    h.controller.refresh(nil); XCTAssertFalse(h.controller.isPresented)
    XCTAssertTrue(h.pending.isEmpty)
    await h.controller.shutdown()
  }

  func testCompleteFeatureRowsAndNativeIdentityAreRequired() async throws {
    let h = try await make()
    let request = try h.source.request(details: h.details(h.source.context))
    XCTAssertEqual(request.items.map(\.url),[h.source.context.observation.catalog.tabs[0].url])
    XCTAssertTrue(request.bookmarkFilled); XCTAssertFalse(request.pinned)

    XCTAssertThrowsError(try RadiusNativeHoverSource.make(tabID: 999,observation: h.source.context.observation,
      anchor: h.source.anchor,envelope: h.source.envelope))
    XCTAssertThrowsError(try RadiusNativeHoverSource.make(tabID: 100,observation: h.source.context.observation,
      anchor: .zero,envelope: h.source.envelope))
    await h.controller.shutdown()
  }

  func testPinnedTileUsesBottomRightPresentationWithoutMovingItsObservedAnchor() async throws {
    let h = try await make()
    let original = h.source.context.observation
    let catalog = NativeBrowserCatalog(snapshot: original.catalog.snapshot,
      tabs: original.catalog.tabs.map { tab in
        .init(webContentsID: tab.webContentsID,
          flags: tab.webContentsID == 100 ? tab.flags.union(.pinned) : tab.flags,
          group: tab.group, split: tab.split, title: tab.title, url: tab.url)
      }, groups: original.catalog.groups)
    let observed = try NativeBrowserWindowObservation(catalog: catalog,
      activeNavigation: original.activeNavigation, layout: original.layout)
    for width in [50.0, 172, 340] { for height in [32.0, 40, 52] {
      let tile = CGRect(x: 182, y: 18, width: width, height: height)
      h.source = try .make(tabID: 100, observation: observed, anchor: tile, envelope: h.source.envelope)
      let request = try h.source.request(details: h.details(h.source.context))
      XCTAssertEqual(h.source.anchor, tile, "Identity checks keep the actual tile bounds")
      XCTAssertEqual(request.anchorRect.cgRect, tile.offsetBy(dx: 0, dy: height))
      XCTAssertTrue(request.pinned)
      XCTAssertEqual(request.placement, "right")
      // Convert the top-down request to screen coordinates as the session does.
      let anchor = request.anchorRect.cgRect
      let screen = CGRect(x: anchor.minX, y: 800 - anchor.maxY, width: anchor.width, height: anchor.height)
      let frame = RadiusNativeTabHoverCardPresentation.panelFrame(anchorScreenRect: screen,
        cardSize: .init(width: 264, height: 288),
        hostWindowFrame: .init(x: 0, y: 0, width: 1100, height: 800), placement: request.placement)
      XCTAssertEqual(frame.minX, tile.maxX + RadiusNativeTabHoverCardPresentation.anchorGap)
      XCTAssertEqual(frame.maxY, 800 - tile.maxY, "The card begins at the bottom of the actual tile")
    } }
    await h.show()
    h.controller.leave(100); h.advance(0.139)
    h.event("card-hover-enter"); h.advance(1)
    XCTAssertTrue(h.controller.isPresented, "Crossing the corner gap into the card must preserve it")
    h.event("button-click", button: "pin"); await h.settle()
    XCTAssertEqual(h.actions.first?.0, .setPinned(false))
    await h.controller.shutdown()
  }

  func testNativeOnlySplitPreviewProjectsTheSameWholeLayoutForEveryHoveredLeaf() async throws {
    let h = try await make()
    let original = h.source.context.observation
    func id(_ value: String) -> NativeBrowserLayoutID { .init(value: value, utf8: Data(value.utf8)) }
    func leaf(_ value: Int32) -> NativeBrowserLayoutNode {
      .init(id: id("leaf-\(value)"), metadataJSON: nil, kind: .leaf, webContentsID: value, children: [])
    }
    let layout = NativeBrowserLayout(snapshot: original.snapshot,
      slots: [.init(id: id("split-slot"), metadataJSON: nil, rootNodeIndex: 0)], nodes: [
        .init(id: id("root"), metadataJSON: nil, kind: .horizontal, webContentsID: nil,
          children: [.init(nodeIndex: 1, size: 1), .init(nodeIndex: 2, size: 3)]),
        leaf(100), leaf(101),
      ], activeSlotIndex: 0, focusedNodeIndex: 1, tabIDsInOrder: [100, 101])
    let observed = try NativeBrowserWindowObservation(catalog: original.catalog,
      activeNavigation: original.activeNavigation, layout: layout)
    var previous: [RadiusNativeTabHoverPreviewPane]?
    for hovered: Int32 in [100, 101] {
      let source = try RadiusNativeHoverSource.make(tabID: hovered, observation: observed,
        anchor: h.source.anchor, envelope: h.source.envelope)
      let request = try source.request(details: h.details(source.context))
      let panes = try XCTUnwrap(request.previewPanes)
      XCTAssertEqual(panes.map(\.tabId), [100, 101])
      XCTAssertEqual(panes.map { $0.rect.cgRect }, [
        CGRect(x: 0, y: 0, width: 0.25, height: 1),
        CGRect(x: 0.25, y: 0, width: 0.75, height: 1),
      ])
      if let previous { XCTAssertEqual(panes, previous) }
      previous = panes
      XCTAssertNil(request.previewDataUri)
    }
    await h.controller.shutdown()
  }

  func testShutdownCancelsEveryTimerAndRejectsLateInput() async throws {
    let h = try await make(); await h.show()
    h.event("button-hover-enter",button: "split")
    let callback = h.events
    await h.controller.shutdown()
    h.controller.enter(h.source); h.advance(100)
    callback?(.init(action:"button-click",buttonId:"pin",anchorRect:nil))
    await h.settle()
    XCTAssertTrue(h.pending.isEmpty); XCTAssertTrue(h.actions.isEmpty)
    XCTAssertFalse(h.controller.isPresented); XCTAssertEqual(h.dismissed.count,1)
  }

  func testSlowCancellationBoundsQueriesAndKeepsOnlyNewestTarget() async throws {
    let h = try await make()
    var replies: [CheckedContinuation<RadiusNativeHoverDetails,Never>] = []
    h.prepare = { _ in await withCheckedContinuation { replies.append($0) } }
    do {
      for offset in 0..<12 {
        h.source = .init(context: h.source.context,
          anchor: .init(x: 8,y: 90 + offset,width: 200,height: 32),envelope: h.source.envelope)
        h.controller.enter(h.source); h.advance(0.5)
        if offset < 2 {
          try await h.waitFor("Both bounded preparations must start") { replies.count == offset + 1 }
        }
      }
      XCTAssertEqual(h.prepareCount,2); XCTAssertEqual(replies.count,2)
      XCTAssertTrue(h.shows.isEmpty)
      replies.removeFirst().resume(returning: h.details(h.source.context))
      try await h.waitFor("The newest target must start when a cancelled query finishes") {
        h.prepareCount == 3 && replies.count == 2
      }
      replies.removeLast().resume(returning: h.details(h.source.context))
      try await h.waitFor("The newest target must be presented") { h.shows.count == 1 }
      XCTAssertEqual(h.shows.first?.1.anchorRect.y,101)
      replies.removeFirst().resume(returning: h.details(h.source.context))
      // Shutdown joins the final cancelled query; scheduler yields cannot prove
      // it finished or that its stale result was ignored.
      await h.controller.shutdown()
      XCTAssertEqual(h.shows.count,1)
    } catch {
      // Prevent a failed deadline from leaking checked continuations or leaving
      // provider tasks with references to a released harness.
      h.controller.hide()
      for reply in replies { reply.resume(returning: h.details(h.source.context)) }
      replies.removeAll()
      await h.controller.shutdown()
      throw error
    }
  }

  func testFeaturePreparationFailureSurfacesAndCannotShowDefaultContent() async throws {
    let h = try await make()
    h.prepare = { _ in throw RadiusNativeHoverError.incompleteFeatureData }
    await h.show()
    XCTAssertFalse(h.controller.isPresented); XCTAssertTrue(h.shows.isEmpty)
    XCTAssertEqual(h.errors.first as? RadiusNativeHoverError,.incompleteFeatureData)
    XCTAssertTrue(h.pending.isEmpty)
    await h.controller.shutdown()
  }

  func testRepeatedClicksAndStaleDwellCannotDispatchTwice() async throws {
    let h = try await make(); await h.show()
    let callback = h.events
    h.event("button-click",button: "bookmark")
    callback?(.init(action:"button-click",buttonId:"bookmark",anchorRect:nil))
    await h.settle()
    XCTAssertEqual(h.actions.count,1); XCTAssertEqual(h.actions[0].0,.toggleBookmark)
    h.controller.enter(h.source); h.advance(0); await h.settle()
    h.event("button-hover-enter",button:"split")
    h.valid = false; h.advance(0.7); await h.settle()
    XCTAssertEqual(h.actions.count,1)
    await h.controller.shutdown()
  }
}
