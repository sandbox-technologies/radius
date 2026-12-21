import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

struct ReceivedNavigation: Equatable {
  let id: UInt64
  let model: UInt64
  let layout: UInt64
  let navigation: UInt64
  let documentHigh: UInt64
  let documentLow: UInt64
  let contents: Int32
  let action: UInt32
  let entry: Int32
  let flags: UInt32
  let url: String
  let referrer: String
  let headers: String

  init(_ command: ElectronNativeBrowserNavigateV1) {
    func text(_ start: UnsafePointer<UInt8>?, _ count: UInt64) -> String {
      String(decoding: UnsafeBufferPointer(start: start, count: Int(count)), as: UTF8.self)
    }
    id = command.command_id
    model = command.expected_model_revision
    layout = command.expected_layout_revision
    navigation = command.expected_navigation_revision
    documentHigh = command.expected_document.high
    documentLow = command.expected_document.low
    contents = command.web_contents_id
    action = command.action
    entry = command.history_entry_id
    flags = command.flags
    url = text(command.url, command.url_length)
    referrer = text(command.referrer, command.referrer_length)
    headers = text(command.extra_headers, command.extra_headers_length)
  }
}

// Transport/lifetime double only. No Chromium history, loading, policy, or
// dispatch is simulated or certified by these tests.
final class FakeNavigationDispatch {
  var received: [ReceivedNavigation] = []
  var pending: [UInt64: (ElectronNativeBrowserNavigationCommandObserverV1, UnsafeMutableRawPointer?)] = [:]
  var receipts: [UInt64: ElectronNativeBrowserNavigationCommandResultV1] = [:]
  var synchronousStatus: UInt32?
  var returnedStatus: UInt32?
  var cancellationStatus = UInt32(ELECTRON_NATIVE_BROWSER_OK)
  var cancellations: [UInt64] = []

  func complete(_ id: UInt64, state: ElectronNativeBrowserStateV1,
                status: Int = ELECTRON_NATIVE_BROWSER_OK,
                disposition: Int = ELECTRON_NATIVE_NAVIGATION_DISPATCHED,
                mutate: (inout ElectronNativeBrowserNavigationCommandResultV1) -> Void = { _ in }) {
    var result = ElectronNativeBrowserNavigationCommandResultV1(
      command: .init(status: UInt32(status),
        changed: disposition == ELECTRON_NATIVE_NAVIGATION_DISPATCHED ? 1 : 0,
        replayed: 0, reserved: 0, state: state),
      disposition: UInt32(disposition), reserved: 0, navigation_revision: 9_007_199_254_741_999)
    mutate(&result)
    receipts[id] = result
    let (callback, context) = pending.removeValue(forKey: id)!
    callback(context, id, &result)
    // Do not touch borrowed client context after callback, which may close it.
  }
}

extension FakeBrowser {
  static var navigationCommandAPI: ElectronNativeBrowserAPIv1 {
    var table = navigationAPI
    let decisions = decisionAPI
    let closing = closingAPI
    table.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_NAVIGATION_COMMANDS |
      ELECTRON_NATIVE_BROWSER_CAP_NAVIGATION_DECISIONS | ELECTRON_NATIVE_BROWSER_CAP_CLOSE)
    table.acquire_navigation_decisions = decisions.acquire_navigation_decisions
    table.reply_navigation_decision = decisions.reply_navigation_decision
    table.release_navigation_decisions = decisions.release_navigation_decisions
    table.close_tab = closing.close_tab
    table.reply_close = closing.reply_close
    table.cancel_close = closing.cancel_close
    table.navigate = { host, pointer, callback, context, output in
      let fake = FakeBrowser.from(host)
      let command = ReceivedNavigation(pointer!.pointee)
      let dispatch = fake.navigationDispatch
      dispatch.received.append(command)
      if var receipt = dispatch.receipts[command.id] {
        receipt.command.replayed = 1
        output?.pointee = receipt
        return receipt.command.status
      }
      let status = dispatch.synchronousStatus ?? (fake.decisions.callback == nil
        ? UInt32(ELECTRON_NATIVE_BROWSER_UNAVAILABLE) : UInt32(ELECTRON_NATIVE_BROWSER_PENDING))
      output?.pointee = .init(command: .init(status: status, changed: 0, replayed: 0,
        reserved: 0, state: fake.state), disposition: 0, reserved: 0, navigation_revision: 0)
      if status == UInt32(ELECTRON_NATIVE_BROWSER_PENDING) {
        dispatch.pending[command.id] = (callback!, context)
      }
      return dispatch.returnedStatus ?? status
    }
    table.cancel_navigation = { host, id in
      let dispatch = FakeBrowser.from(host).navigationDispatch
      dispatch.cancellations.append(id)
      return dispatch.cancellationStatus
    }
    table.close = { host in
      let fake = FakeBrowser.from(host)
      guard fake.navigationDispatch.pending.isEmpty, fake.closing.callback == nil else {
        return UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
      }
      fake.decisions.release()
      return FakeBrowser.api.close!(host)
    }
    return table
  }
}

final class NativeBrowserNavigationCommandTests: XCTestCase {
  private enum Deadline: Error { case exceeded }
  @MainActor private func until(_ condition: () -> Bool) async throws {
    let deadline = ContinuousClock.now.advanced(by: .seconds(3))
    while !condition() {
      guard ContinuousClock.now < deadline else { throw Deadline.exceeded }
      try await Task.sleep(for: .milliseconds(1))
    }
  }
  @MainActor private func acquire(_ client: NativeBrowserClient) throws {
    try client.acquireNavigationDecisions(resolve: { _ in .cancel },
      onCompletion: { _ in }, onFailure: { _, error in XCTFail("\(error)") })
  }

  @MainActor func testMissingCapabilityFunctionAndPolicyOwnershipFailWithoutDispatchOrIDConsumption() async throws {
    let fake = FakeBrowser()
    for mutation: (inout ElectronNativeBrowserAPIv1) -> Void in [
      { $0.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_NAVIGATION_COMMANDS) },
      { $0.navigate = nil }, { $0.cancel_navigation = nil }
    ] {
      var api = FakeBrowser.navigationCommandAPI
      mutation(&api)
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
      let navigation = try await client.readNavigation(for: 100)
      try acquire(client)
      XCTAssertThrowsError(try client.navigation(.back, expecting: navigation)) {
        XCTAssertEqual($0 as? NativeBrowserClientError, .missingCapability)
      }
      XCTAssertEqual(try client.creation(.init(url: "about:blank"), expecting: navigation.snapshot).commandID, 1)
      try client.close()
    }
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationCommandAPI)
    defer { try? client.close() }
    let navigation = try await client.readNavigation(for: 100)
    XCTAssertThrowsError(try client.navigation(.back, expecting: navigation)) {
      XCTAssertEqual(($0 as? NativeBrowserFailure)?.code, UInt32(ELECTRON_NATIVE_BROWSER_UNAVAILABLE))
    }
    try acquire(client)
    XCTAssertEqual(try client.navigation(.back, expecting: navigation).commandID, 1)
    XCTAssertTrue(fake.navigationDispatch.received.isEmpty)
  }

  @MainActor func testAllActionsMarshalExactNativeGuardsAndOwnedStringsOnSharedSequence() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationCommandAPI)
    defer { try? client.close() }
    try acquire(client)
    let navigation = try await client.readNavigation(for: 100)
    var options = NativeBrowserURLNavigation(url: "https://example.test/世界", referrer: "https://referrer.test/",
                                              extraHeaders: "X-Test: one\r\nX-Second: two")
    let actions: [NativeBrowserNavigationAction] = [.loadURL(options), .back, .forward,
      .historyEntry(73), .reload(ignoreCache: true), .stop, .reload(ignoreCache: false)]
    options.url = "https://changed.test/"
    for (offset, action) in actions.enumerated() {
      let request = try client.navigation(action, expecting: navigation)
      let operation = Task { @MainActor in try await client.execute(request) }
      try await until { fake.navigationDispatch.pending[request.commandID] != nil }
      let received = try XCTUnwrap(fake.navigationDispatch.received.last)
      XCTAssertEqual(received.id, UInt64(offset + 1))
      XCTAssertEqual(received.model, navigation.snapshot.modelRevision)
      XCTAssertEqual(received.layout, 28)
      XCTAssertEqual(received.navigation, 9_007_199_254_740_999)
      XCTAssertEqual(received.documentHigh, 0xfedcba9876543210)
      XCTAssertEqual(received.documentLow, 0x123456789abcdef0)
      XCTAssertEqual(received.contents, 100)
      XCTAssertEqual(received.action, [1, 2, 3, 4, 5, 6, 5][offset])
      XCTAssertEqual(received.entry, offset == 3 ? 73 : -1)
      XCTAssertEqual(received.flags, offset == 4 ? 1 : 0)
      XCTAssertEqual(received.url, offset == 0 ? "https://example.test/世界" : "")
      XCTAssertEqual(received.referrer, offset == 0 ? "https://referrer.test/" : "")
      XCTAssertEqual(received.headers, offset == 0 ? "X-Test: one\r\nX-Second: two" : "")
      fake.navigationDispatch.complete(request.commandID, state: fake.state)
      let outcome = try await operation.value
      XCTAssertTrue(outcome.wasDispatched)
      XCTAssertEqual(outcome.navigationRevision, 9_007_199_254_741_999)
      XCTAssertEqual(outcome.snapshot?.modelRevision, fake.state.model_revision)
    }
    XCTAssertEqual(try client.creation(.init(url: "about:blank"), expecting: navigation.snapshot).commandID, 8)
  }

  @MainActor func testPendingDuplicateIsBusyAndCompletedReplayWorksAfterLeaseRelease() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationCommandAPI)
    defer { try? client.close() }
    try acquire(client)
    let request = try client.navigation(.back, expecting: await client.readNavigation(for: 100))
    let operation = Task { @MainActor in try await client.execute(request) }
    try await until { !fake.navigationDispatch.pending.isEmpty }
    let duplicate = try await client.execute(request)
    XCTAssertEqual(duplicate.status, UInt32(ELECTRON_NATIVE_BROWSER_BUSY))
    XCTAssertFalse(duplicate.wasDispatched)
    XCTAssertEqual(fake.navigationDispatch.received.count, 1)
    XCTAssertThrowsError(try client.close())
    fake.navigationDispatch.complete(request.commandID, state: fake.state,
      disposition: ELECTRON_NATIVE_NAVIGATION_NO_TARGET)
    let result = try await operation.value
    XCTAssertEqual(result.disposition, .noTarget)
    XCTAssertFalse(result.wasDispatched)
    try client.releaseNavigationDecisions()
    let replay = try await client.execute(request)
    XCTAssertTrue(replay.replayed)
    XCTAssertEqual(replay.disposition, .noTarget)
    XCTAssertTrue(fake.navigationDispatch.pending.isEmpty)
  }

  @MainActor func testFreshExecutionAfterLeaseReleaseAndStaleFailureNeverRetry() async throws {
    for status in [ELECTRON_NATIVE_BROWSER_UNAVAILABLE, ELECTRON_NATIVE_BROWSER_STALE_REVISION] {
      let fake = FakeBrowser()
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationCommandAPI)
      defer { try? client.close() }
      try acquire(client)
      let request = try client.navigation(.stop, expecting: await client.readNavigation(for: 100))
      if status == ELECTRON_NATIVE_BROWSER_UNAVAILABLE { try client.releaseNavigationDecisions() }
      else { fake.navigationDispatch.synchronousStatus = UInt32(status) }
      let result = try await client.execute(request)
      XCTAssertEqual(result.status, UInt32(status))
      XCTAssertEqual(result.disposition, .notDispatched)
      XCTAssertEqual(fake.navigationDispatch.received.count, 1)
      XCTAssertTrue(fake.navigationDispatch.pending.isEmpty)
    }
  }

  @MainActor func testWrongOwnerAndClosedRequestsNeverCallTheProvider() async throws {
    let fake = FakeBrowser(), other = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationCommandAPI)
    let foreign = try NativeBrowserClient(nativeContentView: other.nativeView, api: FakeBrowser.navigationCommandAPI)
    defer { try? foreign.close() }
    try acquire(client); try acquire(foreign)
    let navigation = try await client.readNavigation(for: 100)
    XCTAssertThrowsError(try foreign.navigation(.back, expecting: navigation)) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .wrongClient)
    }
    let request = try client.navigation(.back, expecting: navigation)
    do { _ = try await foreign.execute(request); XCTFail("accepted foreign request") }
    catch { XCTAssertEqual(error as? NativeBrowserClientError, .wrongClient) }
    XCTAssertThrowsError(try foreign.cancel(request))
    try client.close()
    XCTAssertThrowsError(try client.navigation(.back, expecting: navigation))
    do { _ = try await client.execute(request); XCTFail("accepted closed request") }
    catch { XCTAssertEqual(error as? NativeBrowserClientError, .closed) }
    XCTAssertTrue(fake.navigationDispatch.received.isEmpty && other.navigationDispatch.received.isEmpty)
  }

  @MainActor func testValidationOfLengthsNULAndStableHistoryIdentityPrecedesCommandAllocation() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationCommandAPI)
    defer { try? client.close() }
    try acquire(client)
    let navigation = try await client.readNavigation(for: 100)
    let invalid: [NativeBrowserNavigationAction] = [
      .loadURL(.init(url: "")), .loadURL(.init(url: "https://a.test/\0")),
      .loadURL(.init(url: String(repeating: "x", count: Int(ELECTRON_NATIVE_BROWSER_MAX_URL_BYTES) + 1))),
      .loadURL(.init(url: "about:blank", referrer: "https://a.test/\0")),
      .loadURL(.init(url: "about:blank", referrer: String(repeating: "x", count: Int(ELECTRON_NATIVE_BROWSER_MAX_URL_BYTES) + 1))),
      .loadURL(.init(url: "about:blank", extraHeaders: "X: a\0b")),
      .loadURL(.init(url: "about:blank", extraHeaders: String(repeating: "x", count: Int(ELECTRON_NATIVE_BROWSER_MAX_NAVIGATION_HEADERS_BYTES) + 1))),
      .historyEntry(-1), .historyEntry(0), .historyEntry(1), .historyEntry(99)
    ]
    for action in invalid {
      XCTAssertThrowsError(try client.navigation(action, expecting: navigation)) {
        XCTAssertEqual(($0 as? NativeBrowserFailure)?.code, UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT))
      }
    }
    XCTAssertEqual(try client.navigation(.historyEntry(51), expecting: navigation).commandID, 1)
    XCTAssertTrue(fake.navigationDispatch.received.isEmpty)
  }

  @MainActor func testTaskCancellationWaitsForNativeCompletionEvenAfterDispatchBoundary() async throws {
    for tooLate in [false, true] {
      let fake = FakeBrowser()
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationCommandAPI)
      defer { try? client.close() }
      try acquire(client)
      fake.navigationDispatch.cancellationStatus = UInt32(tooLate ? ELECTRON_NATIVE_BROWSER_BUSY : ELECTRON_NATIVE_BROWSER_OK)
      let request = try client.navigation(.loadURL(.init(url: "https://app.test/")),
        expecting: await client.readNavigation(for: 100))
      var completed = false
      let operation = Task { @MainActor in
        let result = try await client.execute(request)
        completed = true
        return result
      }
      try await until { !fake.navigationDispatch.pending.isEmpty }
      operation.cancel()
      try await until { !fake.navigationDispatch.cancellations.isEmpty }
      XCTAssertFalse(completed)
      XCTAssertNotNil(fake.context)
      fake.navigationDispatch.complete(request.commandID, state: fake.state,
        status: tooLate ? ELECTRON_NATIVE_BROWSER_OK : ELECTRON_NATIVE_BROWSER_CANCELLED,
        disposition: tooLate ? ELECTRON_NATIVE_NAVIGATION_DISPATCHED : ELECTRON_NATIVE_NAVIGATION_NOT_DISPATCHED)
      let result = try await operation.value
      XCTAssertEqual(result.wasDispatched, tooLate)
      XCTAssertEqual(result.status, UInt32(tooLate ? ELECTRON_NATIVE_BROWSER_OK : ELECTRON_NATIVE_BROWSER_CANCELLED))
    }
  }

  @MainActor func testPrecancelledTaskNeverSubmits() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationCommandAPI)
    defer { try? client.close() }
    try acquire(client)
    let request = try client.navigation(.stop, expecting: await client.readNavigation(for: 100))
    let operation = Task { @MainActor in
      withUnsafeCurrentTask { $0?.cancel() }
      return try await client.execute(request)
    }
    do { _ = try await operation.value; XCTFail("submitted cancelled task") }
    catch { XCTAssertTrue(error is CancellationError) }
    XCTAssertTrue(fake.navigationDispatch.received.isEmpty)
  }

  @MainActor func testShutdownDrainsBothCloseAndNavigationBeforeReleasingContext() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationCommandAPI)
    try acquire(client)
    let request = try client.navigation(.stop, expecting: await client.readNavigation(for: 100))
    let closeRequest = try client.closing(101, expecting: client.readSnapshot())
    let navigation = Task { @MainActor in try await client.execute(request) }
    let closing = Task { @MainActor in try await client.execute(closeRequest) { _ in false } }
    try await until { fake.closing.callback != nil && !fake.navigationDispatch.pending.isEmpty }
    let shutdown = Task { @MainActor in try await client.shutdown() }
    try await until { fake.closing.cancellationCalls > 0 && !fake.navigationDispatch.cancellations.isEmpty }
    fake.navigationDispatch.complete(request.commandID, state: fake.state,
      status: ELECTRON_NATIVE_BROWSER_CANCELLED, disposition: ELECTRON_NATIVE_NAVIGATION_NOT_DISPATCHED)
    _ = try await navigation.value
    XCTAssertEqual(fake.closed, 0)
    XCTAssertNotNil(fake.context)
    fake.closing.complete(ELECTRON_NATIVE_BROWSER_CANCELLED, state: fake.state)
    _ = try await closing.value
    try await shutdown.value
    XCTAssertEqual(fake.closed, 1)
    XCTAssertNil(fake.context)
    XCTAssertNil(fake.decisions.context)
  }

  @MainActor func testMalformedTerminalReceiptsFailWithoutRepair() async throws {
    let mutations: [(inout ElectronNativeBrowserNavigationCommandResultV1) -> Void] = [
      { $0.reserved = 1 }, { $0.command.reserved = 1 }, { $0.command.state.reserved = 1 },
      { $0.command.replayed = 2 }, { $0.disposition = 4 }, { $0.command.changed = 0 },
      { $0.command.status = 999 }, { $0.command.status = UInt32(ELECTRON_NATIVE_BROWSER_PENDING) },
      { $0.command.state.model_revision = 0 }, { $0.command.state.window_session_id = 0 },
      { $0.command.state.layout_revision = 0 }, { $0.disposition = 0; $0.command.changed = 0 }
    ]
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationCommandAPI)
    defer { try? client.close() }
    try acquire(client)
    for mutate in mutations {
      let request = try client.navigation(.stop, expecting: await client.readNavigation(for: 100))
      let operation = Task { @MainActor in try await client.execute(request) }
      try await until { !fake.navigationDispatch.pending.isEmpty }
      fake.navigationDispatch.complete(request.commandID, state: fake.state, mutate: mutate)
      do { _ = try await operation.value; XCTFail("accepted malformed receipt") }
      catch { XCTAssertEqual(error as? NativeBrowserClientError, .invalidABI) }
    }
    fake.navigationDispatch.synchronousStatus = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION)
    fake.navigationDispatch.returnedStatus = UInt32(ELECTRON_NATIVE_BROWSER_UNAVAILABLE)
    let request = try client.navigation(.stop, expecting: await client.readNavigation(for: 100))
    do { _ = try await client.execute(request); XCTFail("accepted status mismatch") }
    catch { XCTAssertEqual(error as? NativeBrowserClientError, .invalidABI) }
  }

  @MainActor func testOpenedInAppAndWindowLossDoNotInventNavigationSuccess() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationCommandAPI)
    defer { try? client.close() }
    try acquire(client)
    for windowLost in [false, true] {
      let request = try client.navigation(.loadURL(.init(url: "https://app.test/")),
        expecting: await client.readNavigation(for: 100))
      let operation = Task { @MainActor in try await client.execute(request) }
      try await until { !fake.navigationDispatch.pending.isEmpty }
      fake.navigationDispatch.complete(request.commandID, state: fake.state,
        status: windowLost ? ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED : ELECTRON_NATIVE_BROWSER_OK,
        disposition: windowLost ? ELECTRON_NATIVE_NAVIGATION_DISPATCHED : ELECTRON_NATIVE_NAVIGATION_OPENED_IN_APP,
        mutate: { if windowLost { $0.command.state = .init(); $0.navigation_revision = 0 } })
      let result = try await operation.value
      XCTAssertEqual(result.wasDispatched, windowLost)
      XCTAssertEqual(result.disposition, windowLost ? .dispatched : .openedInApp)
      XCTAssertEqual(result.snapshot == nil, windowLost)
      XCTAssertEqual(result.navigationRevision == nil, windowLost)
    }
  }

  @MainActor func testPendingOperationRetainsClientAfterOtherOwnersReleaseOnWorker() async throws {
    let fake = FakeBrowser()
    fake.onClose = { XCTAssertTrue(Thread.isMainThread) }
    var client: NativeBrowserClient? = try NativeBrowserClient(nativeContentView: fake.nativeView,
                                                              api: FakeBrowser.navigationCommandAPI)
    weak var weakClient = client
    try acquire(client!)
    let request = try client!.navigation(.stop, expecting: await client!.readNavigation(for: 100))
    let operation = Task { @MainActor [owner = client!] in try await owner.execute(request) }
    try await until { !fake.navigationDispatch.pending.isEmpty }
    let release = Task.detached { [owner = client!] in withExtendedLifetime(owner) {} }
    client = nil
    await release.value
    XCTAssertNotNil(weakClient)
    XCTAssertEqual(fake.closed, 0)
    fake.navigationDispatch.complete(request.commandID, state: fake.state)
    _ = try await operation.value
    try await until { fake.closed == 1 }
    XCTAssertNil(weakClient)
    XCTAssertNil(fake.context)
    XCTAssertNil(fake.decisions.context)
  }
}
