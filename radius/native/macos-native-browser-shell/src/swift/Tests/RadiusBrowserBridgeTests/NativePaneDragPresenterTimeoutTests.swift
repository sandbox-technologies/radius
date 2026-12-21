import AppKit
import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser
@testable import RadiusNativeTabs

/// Real presenter, drag session, motion and C-ABI client/lease, with controlled
/// engine transport, clock, motion policy and header image. No private state is
/// seeded, no window is shown, and no event is posted to AppKit or the pointer.
/// The production sidebar destination avoids the floating miniature NSPanel.
@MainActor final class NativePaneDragPresenterTimeoutTests: XCTestCase {
  private final class Clock {
    var time: TimeInterval = 100
  }

  private final class FlippedView: NSView {
    override var isFlipped: Bool { true }
  }

  private enum SetupError: Error, Equatable { case headerImage }

  @MainActor private final class Fixture {
    let clock = Clock()
    let fake = FakeBrowser()
    let coordinator = RadiusNativeDragCoordinator()
    let window: NSWindow
    let root: NSView
    let source = NSView()
    let modelSource = NSView()
    let presenter: RadiusNativePaneDragPresenter
    var failures: [String] = []
    var presentations: [Bool] = []
    var appKitReady = false
    var preparations = 0
    var configuration: RadiusNativePaneDragPresenter.Configuration

    init(reducedMotion: Bool = false, makeHeaderImage: (() throws -> CGImage)? = nil) throws {
      guard #available(macOS 14, *) else { throw XCTSkip("Native pane dragging requires macOS 14") }
      // Hidden sidebar fixtures do not need to change process-wide activation
      // policy. Finish throwing setup before allocating any window resources.
      _ = NSApplication.shared
      let initialConfiguration = try Self.configuration(revision: fake.state.layout_revision)
      let image = try (makeHeaderImage ?? Self.headerImage)()
      window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 600),
        styleMask: .borderless, backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      root = FlippedView(frame: .init(x: 0, y: 0, width: 1000, height: 600))
      root.wantsLayer = true
      window.contentView = root
      root.addSubview(source)
      root.addSubview(modelSource)
      fake.state.tab_count = 2
      configuration = initialConfiguration
      let fake = self.fake, clock = self.clock, modelSource = self.modelSource
      var api = FakeBrowser.paneAPI
      api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_PREVIEWS | ELECTRON_NATIVE_BROWSER_CAP_PANE_SIDEBAR)
      presenter = RadiusNativePaneDragPresenter(root: root, source: source, modelSource: modelSource,
        dragCoordinator: coordinator, now: { clock.time }, reducedMotion: { reducedMotion },
        browser: .init(enabled: { true }, open: { view in
          XCTAssertTrue(view === modelSource, "Read the logical model owner, not the physical presentation view")
          return try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
        }))
      presenter.captureHeader = { _, _, _, _ in image }
      presenter.onFailure = { [weak self] in self?.failures.append($0) }
      presenter.onPresentation = { [weak self] in self?.presentations.append($0) }
      presenter.canFinishPresentation = { [weak self] in self?.appKitReady == true }
      presenter.onPreparePresentationHandoff = { [weak self] in self?.preparations += 1 }
      presenter.sidebarGeometry = { _, _ in
        .init(bounds: .init(x: 0, y: 80, width: 256, height: 400), items: [
          .init(id: "split", kind: .tab, tabIds: [100, 101], groupId: nil, title: "A and B",
            active: true, pinned: false, collapsed: false,
            frame: .init(x: 8, y: 100, width: 240, height: 28))
        ])
      }
      presenter.configure(configuration)
      XCTAssertFalse(window.isVisible)
    }

    static func headerImage() throws -> CGImage {
      try XCTUnwrap(CGContext(data: nil, width: 1, height: 36, bitsPerComponent: 8,
        bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.makeImage())
    }

    static func configuration(revision: UInt64, extracted: Bool = false) throws -> RadiusNativePaneDragPresenter.Configuration {
      let leaves: [RadiusNativeTabSlotNode] = [.leaf(id: "a", tabId: 100), .leaf(id: "b", tabId: 101)]
      let slot = RadiusNativeTabSlot(id: "slot", root: extracted ? leaves[1] : .split(id: "split", axis: .horizontal,
        children: leaves, sizes: [1, 1]))
      let projection = try RadiusNativePaneKitAdapter.project(slot: slot, revision: revision, focusedCellID: extracted ? "b" : "a")
      let bounds = CGRect(x: 256, y: 0, width: 744, height: 600)
      let panes = try RadiusNativePaneDragPresenter.previewFrames(projection.snapshot, in: bounds)
      let viewports = panes.mapValues { CGRect(x: $0.minX, y: $0.minY + 36, width: $0.width, height: $0.height - 36) }
      return .init(projection: projection, bounds: bounds, panes: panes, viewports: viewports,
        titles: ["a": "A", "b": "B"], dark: false, accentColor: .systemBlue)
    }

    var target: CGPoint { .init(x: 100, y: 120) }

    func beginPreview() throws {
      let pane = try XCTUnwrap(configuration.panes["a"])
      let press = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown,
        location: root.convert(.init(x: pane.midX, y: pane.minY + 10), to: nil),
        modifierFlags: [], timestamp: clock.time, windowNumber: window.windowNumber,
        context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
      XCTAssertTrue(presenter.press(cellID: "a", event: press, click: {}))
      presenter.move(to: target)
      XCTAssertEqual(coordinator.current?.artifact, .sidebarRow)
      XCTAssertTrue(window.childWindows?.isEmpty ?? true, "No floating miniature may be ordered")
      XCTAssertFalse(window.isVisible)
      XCTAssertTrue(presenter.active)
      XCTAssertTrue(presenter.presenting)
      XCTAssertNotNil(coordinator.current)
      XCTAssertTrue(fake.paneDrag.phases.contains(0), "Actual native lease acquisition must run")
      XCTAssertTrue(fake.paneDrag.phases.contains(4), "Actual preparation must run")
      // Sample a halfway preview so Escape has a nontrivial return animation.
      clock.time += RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 2000
      presenter.render()
    }

    func commitDrop() throws {
      presenter.release(at: target)
      XCTAssertEqual(presenter.committedCount, 1)
      XCTAssertEqual(fake.paneDrag.moveCalls, 1, "Exactly one semantic engine command")
      XCTAssertEqual(fake.paneDrag.move?.source_id, 100)
      XCTAssertEqual(fake.paneDrag.move?.target_id, 101)
      XCTAssertEqual(fake.paneDrag.move?.zone, 6)
      configuration = try Self.configuration(revision: fake.state.layout_revision, extracted: true)
      publishCommittedGeometry()
    }

    func publishCommittedGeometry() {
      presenter.configure(configuration, visibleFrames: configuration.viewports.map { id, frame in
        .init(tabID: Int32(configuration.projection.tabIDsByPaneID[id]!), frame: frame)
      }, layoutRevision: fake.state.layout_revision)
    }

    func assertReleased(commits: Int, cancellations: Int, completedDrags: Int = 1,
      file: StaticString = #filePath, line: UInt = #line) {
      XCTAssertFalse(presenter.active, "Presenter must release the frozen configuration", file: file, line: line)
      XCTAssertFalse(presenter.presenting, "Presentation must be idle", file: file, line: line)
      XCTAssertFalse(presenter.animating, "Display driver must stop", file: file, line: line)
      XCTAssertNil(coordinator.current, file: file, line: line)
      XCTAssertTrue(failures.isEmpty, "Timeout recovery is not staleRevision or a rejected move: \(failures)", file: file, line: line)
      XCTAssertEqual(presenter.committedCount, commits, file: file, line: line)
      XCTAssertEqual(fake.paneDrag.moveCalls, commits, file: file, line: line)
      XCTAssertEqual(fake.paneDrag.phases.filter { $0 == 2 }.count, cancellations, file: file, line: line)
      XCTAssertEqual(fake.closed, completedDrags, file: file, line: line)
      XCTAssertEqual(fake.opened, completedDrags, file: file, line: line)
      XCTAssertNil(fake.observer, file: file, line: line)
      XCTAssertNil(fake.catalogObserver, file: file, line: line)
      XCTAssertEqual(presentations, (0..<completedDrags).flatMap { _ in [true, false] }, file: file, line: line)
      XCTAssertEqual(root.subviews.count, 2, "No retained drag chrome", file: file, line: line)
      XCTAssertTrue(window.childWindows?.isEmpty ?? true, file: file, line: line)
      XCTAssertFalse(window.isVisible, "Fixture must remain hidden", file: file, line: line)
    }

    func lateCallbacks() {
      clock.time += 10
      presenter.checkReadiness()
      presenter.render()
      presenter.release(at: target)
      presenter.cancelGesture()
      presenter.cancel()
    }

    func close() {
      presenter.cancel()
      window.close()
    }
  }

  func testFixturePreservesApplicationPolicyOnClose() throws {
    let application = NSApplication.shared, previousPolicy = application.activationPolicy()
    defer { application.setActivationPolicy(previousPolicy) }
    XCTAssertTrue(application.setActivationPolicy(.accessory))
    let f = try Fixture()
    defer { f.close() }
    XCTAssertEqual(application.activationPolicy(), .accessory)
    try f.beginPreview()
    f.close()
    XCTAssertFalse(f.window.isVisible)
    XCTAssertFalse(f.presenter.active)
    XCTAssertEqual(application.activationPolicy(), .accessory)
  }

  func testFixturePreservesApplicationPolicyWhenSetupThrows() throws {
    guard #available(macOS 14, *) else { throw XCTSkip("Native pane dragging requires macOS 14") }
    let application = NSApplication.shared, previousPolicy = application.activationPolicy()
    defer { application.setActivationPolicy(previousPolicy) }
    XCTAssertTrue(application.setActivationPolicy(.accessory))
    let windows = Set(application.windows.map(\.windowNumber))
    XCTAssertThrowsError(try Fixture(makeHeaderImage: { throw SetupError.headerImage })) { error in
      XCTAssertEqual(error as? SetupError, .headerImage)
    }
    XCTAssertEqual(application.activationPolicy(), .accessory)
    XCTAssertEqual(Set(application.windows.map(\.windowNumber)), windows)
  }

  func testStalledReturnRecoversAtDeadlineEvenWithoutAnotherAnimationFrameAndCanRearm() throws {
    let f = try Fixture()
    defer { f.close() }
    let model = f.fake.state
    for attempt in 1...2 {
      try f.beginPreview()
      f.presenter.cancelGesture() // Same entry point as the local Escape handler.
      let started = f.clock.time
      XCTAssertEqual(f.coordinator.current?.phase, .returning)
      XCTAssertTrue(f.presenter.animating)
      let ticks = f.presenter.tickCount
      f.clock.time = started + 1.999
      f.presenter.checkReadiness() // Same entry point as the 20 ms readiness timer.
      XCTAssertTrue(f.presenter.active)
      XCTAssertTrue(f.presenter.animating)
      f.clock.time = started + 2
      f.presenter.checkReadiness()
      XCTAssertEqual(f.presenter.tickCount, ticks, "No display-link progress may be needed for timeout recovery")
      f.assertReleased(commits: 0, cancellations: attempt, completedDrags: attempt)
      XCTAssertEqual(f.fake.state.model_revision, model.model_revision)
      XCTAssertEqual(f.fake.state.layout_revision, model.layout_revision)
      f.lateCallbacks()
      f.assertReleased(commits: 0, cancellations: attempt, completedDrags: attempt)
    }
  }

  func testCommittedSidebarDropTimeoutPreservesAcceptedLayoutAndNeverCommitsTwice() throws {
    let f = try Fixture()
    defer { f.close() }
    try f.beginPreview()
    try f.commitDrop()
    let started = f.clock.time, acceptedModel = f.fake.state.model_revision, acceptedLayout = f.fake.state.layout_revision
    f.appKitReady = true
    f.fake.paneDrag.finishStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    f.clock.time += 0.1
    f.presenter.render()
    f.presenter.checkReadiness()
    XCTAssertGreaterThan(f.preparations, 0)
    XCTAssertTrue(f.fake.paneDrag.phases.contains(5), "Actual native finish must reject the unavailable frame receipt")
    XCTAssertTrue(f.presenter.active)
    f.clock.time = started + 1.999
    f.publishCommittedGeometry() // Geometry churn must not extend the deadline.
    f.presenter.checkReadiness()
    XCTAssertTrue(f.presenter.active)
    f.clock.time = started + 2
    f.presenter.checkReadiness()
    f.assertReleased(commits: 1, cancellations: 1)
    f.lateCallbacks()
    f.assertReleased(commits: 1, cancellations: 1)
    XCTAssertEqual(f.fake.state.model_revision, acceptedModel)
    XCTAssertEqual(f.fake.state.layout_revision, acceptedLayout)
  }

  func testSettledReturnStillTimesOutWhileNativeReceiptIsBusy() throws {
    let f = try Fixture(reducedMotion: true)
    defer { f.close() }
    try f.beginPreview()
    f.appKitReady = true
    f.fake.paneDrag.finishStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    f.presenter.cancelGesture()
    let started = f.clock.time
    XCTAssertFalse(f.presenter.animating)
    XCTAssertGreaterThan(f.preparations, 0)
    XCTAssertTrue(f.fake.paneDrag.phases.contains(3))
    XCTAssertTrue(f.presenter.active)
    f.clock.time = started + 2
    f.presenter.checkReadiness()
    f.assertReleased(commits: 0, cancellations: 1)
  }

  func testReadyHandoffFinishesReturnAndDropWithoutTimeoutCancellation() throws {
    for commit in [false, true] {
      let f = try Fixture(reducedMotion: true)
      defer { f.close() }
      try f.beginPreview()
      f.appKitReady = true
      if commit { try f.commitDrop() } else { f.presenter.cancelGesture() }
      f.presenter.checkReadiness()
      XCTAssertGreaterThan(f.preparations, 0)
      XCTAssertTrue(f.fake.paneDrag.phases.contains(commit ? 5 : 3))
      f.assertReleased(commits: commit ? 1 : 0, cancellations: 0)
      f.lateCallbacks()
      f.assertReleased(commits: commit ? 1 : 0, cancellations: 0)
    }
  }
}
