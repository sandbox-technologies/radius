import CElectronNativeBrowser
import XCTest
@testable import RadiusBrowserBridge

struct ReceivedCreation: Equatable {
  let id: UInt64
  let model: UInt64
  let layout: UInt64
  let url: String
  let index: Int32
  let opener: Int32
  let group: Int32
  let flags: UInt32
}

// In-process C ABI double. Tests Swift marshaling/lifetime and error handling;
// authoritative model behavior belongs to fork integration tests, not this fake.
final class FakeBrowser {
  let paneDrag = FakePaneDrag()
  let paneTransition = FakePaneTransition()
  let restoration = FakeRestoration()
  let sessionCapture = FakeSessionCapture()
  let duplication = FakeDuplication()
  let createAfter = FakeCreateAfter()
  let groupCreation = FakeGroupCreation()
  let grouping = FakeGrouping()
  let groupProperties = FakeGroupProperties()
  let pin = FakePin()
  let reorder = FakeReorder()
  let closing = FakeClosing()
  let viewports = FakeViewports()
  let navigation = FakeNavigationControls()
  let layout = FakeLayoutControls()
  let navigationDispatch = FakeNavigationDispatch()
  let decisions = FakeDecisions()
  var state = ElectronNativeBrowserStateV1(model_revision: 9_007_199_254_740_999,
    layout_revision: 28, window_session_id: 77, active_web_contents_id: 100, tab_count: 200, reserved: 0)
  var observer: ElectronNativeBrowserObserverV1?
  var catalogObserver: ElectronNativeBrowserCatalogObserverV1?
  var paneColorObserver: ElectronNativeBrowserPaneColorObserverV1?
  var paneColorContext: UnsafeMutableRawPointer?
  var paneColorIDs: [Int32] = []
  var presentationRevision: UInt64 = 300
  var catalogStatus = UInt32(ELECTRON_NATIVE_BROWSER_OK)
  var catalogCopies = 0
  var catalogReleases = 0
  var mutateCatalog: ((FakeCatalog) -> Void)?
  var context: UnsafeMutableRawPointer?
  var opened = 0
  var closed = 0
  var onClose: (() -> Void)?
  var createCalls = 0
  var createMutations = 0
  var createStatus = UInt32(ELECTRON_NATIVE_BROWSER_OK)
  var committedCreateID: Int32?
  var receivedCreation: ReceivedCreation?
  var createReceipt: ElectronNativeBrowserCreateResultV1?
  var activations = 0
  var received: ElectronNativeBrowserActivateV1?
  var forcedStatus: UInt32?
  var observationStatus: UInt32 = UInt32(ELECTRON_NATIVE_BROWSER_OK)
  var lastReceipt: ElectronNativeBrowserCommandResultV1?

  var nativeView: UnsafeMutableRawPointer { Unmanaged.passUnretained(self).toOpaque() }
  static func from(_ handle: OpaquePointer?) -> FakeBrowser {
    Unmanaged<FakeBrowser>.fromOpaque(UnsafeRawPointer(handle!)).takeUnretainedValue()
  }
  func notify(_ status: UInt32 = UInt32(ELECTRON_NATIVE_BROWSER_OK)) {
    let callback = observer
    let borrowedContext = context
    var borrowedState = state
    callback?(borrowedContext, status, &borrowedState)
    catalogObserver?(borrowedContext, status, &borrowedState, presentationRevision)
    // Client may have closed itself. Don't reuse the borrowed context.
  }
  static var api: ElectronNativeBrowserAPIv1 {
    ElectronNativeBrowserAPIv1(
      struct_size: UInt32(MemoryLayout<ElectronNativeBrowserAPIv1>.size), abi_version: 1,
      capabilities: UInt64(ELECTRON_NATIVE_BROWSER_CAP_ACTIVATE | ELECTRON_NATIVE_BROWSER_CAP_MODEL_OBSERVATION | ELECTRON_NATIVE_BROWSER_CAP_TAB_CATALOG | ELECTRON_NATIVE_BROWSER_CAP_CREATE),
      open: { view, output in
        let fake = Unmanaged<FakeBrowser>.fromOpaque(view!).takeUnretainedValue()
        fake.opened += 1
        output?.pointee = OpaquePointer(view)
        return UInt32(ELECTRON_NATIVE_BROWSER_OK)
      },
      close: { handle in
        let fake = FakeBrowser.from(handle)
        fake.closed += 1
        fake.observer = nil
        fake.catalogObserver = nil
        fake.paneColorObserver = nil
        fake.paneColorContext = nil
        fake.context = nil
        fake.onClose?()
        return UInt32(ELECTRON_NATIVE_BROWSER_OK)
      },
      read_state: { handle, output in
        output?.pointee = FakeBrowser.from(handle).state
        return UInt32(ELECTRON_NATIVE_BROWSER_OK)
      },
      observe: { handle, callback, context in
        let fake = FakeBrowser.from(handle)
        fake.observer = callback
        fake.context = context
        return fake.observationStatus
      },
      activate: { handle, command, output in
        let fake = FakeBrowser.from(handle)
        let command = command!.pointee
        fake.activations += 1
        if command.command_id == fake.received?.command_id, var receipt = fake.lastReceipt {
          receipt.replayed = 1
          output?.pointee = receipt
          return receipt.status
        }
        fake.received = command
        let status = fake.forcedStatus ?? UInt32(ELECTRON_NATIVE_BROWSER_OK)
        let changed = status == UInt32(ELECTRON_NATIVE_BROWSER_OK)
        if changed {
          fake.state.model_revision += 1
          fake.state.active_web_contents_id = command.web_contents_id
        }
        let receipt = ElectronNativeBrowserCommandResultV1(status: status,
          changed: changed ? 1 : 0, replayed: 0, reserved: 0, state: fake.state)
        fake.lastReceipt = receipt
        output?.pointee = receipt
        return status
      },
      copy_catalog: { handle, output in
        let fake = FakeBrowser.from(handle)
        output?.pointee = nil
        guard fake.catalogStatus == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { return fake.catalogStatus }
        let catalog = FakeCatalog(state: fake.state)
        fake.mutateCatalog?(catalog)
        catalog.onRelease = { fake.catalogReleases += 1 }
        fake.catalogCopies += 1
        output?.pointee = OpaquePointer(Unmanaged.passRetained(catalog).toOpaque())
        return UInt32(ELECTRON_NATIVE_BROWSER_OK)
      },
      catalog_view: { pointer in
        let catalog = Unmanaged<FakeCatalog>.fromOpaque(UnsafeRawPointer(pointer!)).takeUnretainedValue()
        return UnsafePointer(catalog.view)
      },
      release_catalog: { pointer in
        Unmanaged<FakeCatalog>.fromOpaque(UnsafeRawPointer(pointer!)).release()
      },
      observe_catalog: { handle, callback, context in
        let fake = FakeBrowser.from(handle)
        fake.observer = nil
        fake.catalogObserver = callback
        fake.context = context
        return fake.observationStatus
      },
      create_tab: { handle, pointer, output in
        let fake = FakeBrowser.from(handle)
        let command = pointer!.pointee
        fake.createCalls += 1
        let received = ReceivedCreation(id: command.command_id, model: command.expected_model_revision,
          layout: command.expected_layout_revision,
          url: String(decoding: UnsafeBufferPointer(start: command.url, count: Int(command.url_length)), as: UTF8.self),
          index: command.index, opener: command.opener_web_contents_id,
          group: command.native_group_id, flags: command.flags)
        if received == fake.receivedCreation, var receipt = fake.createReceipt {
          receipt.command.replayed = 1
          output?.pointee = receipt
          return receipt.command.status
        }
        fake.receivedCreation = received
        let id = fake.committedCreateID ?? (fake.createStatus == UInt32(ELECTRON_NATIVE_BROWSER_OK) ? 1000 + Int32(fake.createMutations) : -1)
        if id > 0 {
          fake.createMutations += 1
          fake.state.tab_count += 1
          fake.state.model_revision += 1
          if command.flags & UInt32(ELECTRON_NATIVE_CREATE_ACTIVE) != 0 { fake.state.active_web_contents_id = id }
        }
        let result = ElectronNativeBrowserCreateResultV1(command: ElectronNativeBrowserCommandResultV1(
          status: fake.createStatus, changed: id > 0 ? 1 : 0, replayed: 0, reserved: 0, state: fake.state),
          created_web_contents_id: id, reserved: 0)
        fake.createReceipt = result
        output?.pointee = result
        return fake.createStatus
      }, close_tab: nil, reply_close: nil, cancel_close: nil,
      acquire_viewports: nil, read_viewport_state: nil, read_viewport: nil,
      present_viewports: nil, focus_viewport: nil,
      copy_navigation: nil, navigation_view: nil, release_navigation: nil, blur_viewport: nil,
      acquire_navigation_decisions: nil, reply_navigation_decision: nil, release_navigation_decisions: nil,
      navigate: nil, cancel_navigation: nil, copy_layout: nil, layout_view: nil, release_layout: nil,
      reorder_tabs: nil, set_pinned: nil, move_to_group: nil, update_group: nil, create_group: nil,
      create_tab_after: nil, duplicate_tab: nil, prepare_restore: nil, release_restore_plan: nil,
      restore_window: nil, restore_result_view: nil, release_restore_result: nil,
      copy_session: nil, session_view: nil, release_session: nil,
      read_viewport_v2: nil, present_viewports_v2: nil, move_pane: nil, present_pane_drag: nil,
      observe_pane_colors: nil, read_pane_color_stats: nil, present_pane_transition: nil)
  }
}

final class NativeBrowserClientTests: XCTestCase {
  @MainActor
  func testFinalReleaseFromWorkerClosesOnMainActor() async throws {
    let closed = expectation(description: "native handle closed on main actor")
    let fake = FakeBrowser()
    fake.onClose = {
      XCTAssertTrue(Thread.isMainThread)
      closed.fulfill()
    }
    var client: NativeBrowserClient? = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
    let release = Task.detached { [lastOwner = client!] in
      XCTAssertFalse(Thread.isMainThread)
      withExtendedLifetime(lastOwner) {}
    }
    client = nil
    await release.value
    await fulfillment(of: [closed], timeout: 5)
    XCTAssertEqual(fake.closed, 1)
    XCTAssertNil(fake.context)
  }

  func testMissingRuntimeExportFailsWithoutFallback() async throws {
    try await MainActor.run {
      let fake = FakeBrowser()
      XCTAssertThrowsError(try NativeBrowserClient(nativeContentView: fake.nativeView, getAPI: nil)) {
        XCTAssertEqual($0 as? NativeBrowserClientError, .missingCapability)
      }
      XCTAssertEqual(fake.opened, 0)
    }
  }

  @MainActor
  func testPresentRuntimeExportRejectingTheABIDoesNotOpenOrFallback() throws {
    let fake = FakeBrowser()
    let rejectingAPI: ElectronNativeBrowserGetAPIFn = { version, size in
      XCTAssertEqual(version, UInt32(ELECTRON_NATIVE_BROWSER_ABI_V1))
      XCTAssertEqual(size, UInt32(NativeBrowserClient.minimumAPISize))
      return nil
    }
    XCTAssertThrowsError(try NativeBrowserClient(nativeContentView: fake.nativeView, getAPI: rejectingAPI)) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .invalidABI)
    }
    XCTAssertEqual(fake.opened, 0)
  }

  func testRejectsIncompatibleProviderBeforeOpening() async throws {
    try await MainActor.run {
      let fake = FakeBrowser()
      for mutation: (inout ElectronNativeBrowserAPIv1) -> Void in [
        { $0.abi_version = 2 }, { $0.struct_size = 8 }, { $0.capabilities = 0 },
        { $0.activate = nil }, { $0.observe = nil }, { $0.close = nil },
        { $0.read_state = nil }, { $0.open = nil }, { $0.copy_catalog = nil },
        { $0.catalog_view = nil }, { $0.release_catalog = nil }, { $0.observe_catalog = nil },
        { $0.create_tab = nil }
      ] {
        var api = FakeBrowser.api
        mutation(&api)
        XCTAssertThrowsError(try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)) {
          XCTAssertEqual($0 as? NativeBrowserClientError, .invalidABI)
        }
      }
      XCTAssertEqual(fake.opened, 0)
    }
  }

  func testUInt64FencesAndReplayArePassedWithoutJSONOrRounding() async throws {
    try await MainActor.run {
      let fake = FakeBrowser()
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
      defer { try? client.close() }
      let snapshot = try client.readSnapshot()
      XCTAssertEqual(snapshot.modelRevision, 9_007_199_254_740_999)
      XCTAssertEqual(snapshot.tabCount, 200)
      let request = try client.activation(of: 101, expecting: snapshot)
      let outcome = try client.execute(request)
      XCTAssertTrue(outcome.succeeded)
      XCTAssertEqual(fake.received?.expected_model_revision, snapshot.modelRevision)
      XCTAssertEqual(fake.received?.expected_layout_revision, 28)
      XCTAssertEqual(outcome.snapshot?.activeWebContentsID, 101)
      fake.state.model_revision += 10
      let replay = try client.execute(request)
      XCTAssertTrue(replay.replayed)
      XCTAssertEqual(replay.snapshot, outcome.snapshot) // receipt, not fresh model
      XCTAssertNotEqual(replay.snapshot, try client.readSnapshot())
    }
  }

  func testStaleOutcomeIsNotAutomaticallyRetriedOrInstalled() async throws {
    try await MainActor.run {
      let fake = FakeBrowser()
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
      defer { try? client.close() }
      let snapshot = try client.readSnapshot()
      fake.forcedStatus = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION)
      fake.state.model_revision += 1
      let request = try client.activation(of: 101, expecting: snapshot)
      let result = try client.execute(request)
      XCTAssertFalse(result.succeeded)
      XCTAssertFalse(result.changed)
      XCTAssertEqual(result.snapshot?.modelRevision, snapshot.modelRevision + 1)
      XCTAssertEqual(fake.activations, 1)
      fake.forcedStatus = UInt32(ELECTRON_NATIVE_BROWSER_WRONG_WINDOW)
      let failure = try client.execute(client.activation(of: 200, expecting: snapshot))
      XCTAssertNil(failure.snapshot)
    }
  }

  func testCommandCannotCrossClientAndCloseIsIdempotent() async throws {
    try await MainActor.run {
      let first = FakeBrowser(), second = FakeBrowser()
      let a = try NativeBrowserClient(nativeContentView: first.nativeView, api: FakeBrowser.api)
      let b = try NativeBrowserClient(nativeContentView: second.nativeView, api: FakeBrowser.api)
      defer { try? a.close(); try? b.close() }
      let request = try a.activation(of: 101, expecting: a.readSnapshot())
      XCTAssertThrowsError(try b.execute(request)) {
        XCTAssertEqual($0 as? NativeBrowserClientError, .wrongClient)
      }
      XCTAssertEqual(second.activations, 0)
      XCTAssertThrowsError(try b.activation(of: 101, expecting: a.readSnapshot())) {
        XCTAssertEqual($0 as? NativeBrowserClientError, .wrongClient)
      }
      try a.close()
      try a.close()
      XCTAssertEqual(first.closed, 1)
      XCTAssertThrowsError(try a.execute(request)) {
        XCTAssertEqual($0 as? NativeBrowserClientError, .closed)
      }
      XCTAssertThrowsError(try a.readSnapshot())
    }
  }

  func testObservationCopiesStateAndCanCloseItsOwnClient() async throws {
    try await MainActor.run {
      let fake = FakeBrowser()
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
      var observed: NativeBrowserSnapshot?
      client.onObservation = { result in
        observed = try? result.get()
        try? client.close()
      }
      fake.notify()
      fake.state.active_web_contents_id = 999
      XCTAssertEqual(observed?.activeWebContentsID, 100)
      XCTAssertEqual(fake.closed, 1)
      XCTAssertNil(fake.context)
      XCTAssertNil(fake.observer)
      fake.notify() // callback cancelled; no freed context dereference
      XCTAssertEqual(observed?.activeWebContentsID, 100)
    }
  }

  func testWindowClosureObservationAndFailedSubscriptionCleanup() async throws {
    try await MainActor.run {
      let fake = FakeBrowser()
      var client: NativeBrowserClient? = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
      var failure: NativeBrowserFailure?
      client?.onObservation = { if case .failure(let error) = $0 { failure = error } }
      fake.notify(UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED))
      XCTAssertEqual(failure?.code, UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED))
      client = nil
      XCTAssertEqual(fake.closed, 1)
      XCTAssertNil(fake.context)
      let bad = FakeBrowser()
      bad.observationStatus = UInt32(ELECTRON_NATIVE_BROWSER_UNAVAILABLE)
      XCTAssertThrowsError(try NativeBrowserClient(nativeContentView: bad.nativeView, api: FakeBrowser.api))
      XCTAssertEqual(bad.opened, 1)
      XCTAssertEqual(bad.closed, 1)
      XCTAssertNil(bad.context)
    }
  }
}
