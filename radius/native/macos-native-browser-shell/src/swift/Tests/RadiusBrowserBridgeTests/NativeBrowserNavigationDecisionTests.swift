import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

// Controlled ABI transport double only. Chromium decision routing, native UI,
// and actual PWA window creation require isolated linked/runtime verification.
final class FakeDecisions {
  var callback: ElectronNativeBrowserDecisionObserverV1?
  var context: UnsafeMutableRawPointer?
  var acquires = 0
  var releases = 0
  var acquireStatus = UInt32(ELECTRON_NATIVE_BROWSER_OK)
  var releaseStatus = UInt32(ELECTRON_NATIVE_BROWSER_OK)
  var replyStatus = UInt32(ELECTRON_NATIVE_BROWSER_OK)
  var replies: [(UInt64, UInt32)] = []

  func request(_ id: UInt64, kind: Int = ELECTRON_NATIVE_DECISION_BEFOREUNLOAD,
               state: ElectronNativeBrowserStateV1,
               mutate: (inout ElectronNativeBrowserDecisionEventV1) -> Void = { _ in }) {
    var event = ElectronNativeBrowserDecisionEventV1()
    event.request_id = id
    event.event = UInt32(ELECTRON_NATIVE_DECISION_REQUESTED)
    event.kind = UInt32(kind)
    event.status = UInt32(ELECTRON_NATIVE_BROWSER_PENDING)
    event.flags = UInt32(ELECTRON_NATIVE_DECISION_IS_RELOAD)
    event.state = state
    event.web_contents_id = 100
    event.document = ElectronNativeBrowserTokenV1(high: 99, low: 9_007_199_254_741_000)
    var bytes: [UInt8] = []
    func text(_ value: String) -> ElectronNativeBrowserTextV1 {
      let data = Array(value.utf8)
      let span = ElectronNativeBrowserTextV1(offset: UInt64(bytes.count), length: UInt64(data.count))
      bytes += data
      return span
    }
    event.origin = text("https://origin.test")
    event.url = text("https://app.test/世界")
    event.app_id = text("app-id")
    event.manifest_id = text("manifest-id")
    event.name = text("App\0世界")
    event.scope = text("https://app.test/")
    event.theme_color = text("#abcdef")
    event.background_color = text("#010203")
    bytes.withUnsafeBufferPointer {
      event.utf8 = $0.baseAddress
      event.utf8_length = UInt64($0.count)
      mutate(&event)
      callback?(context, &event)
    }
    // Borrowed event and storage die before the asynchronous UI handler runs.
    bytes = [0]
  }

  func complete(_ id: UInt64, status: Int = ELECTRON_NATIVE_BROWSER_OK) {
    var event = ElectronNativeBrowserDecisionEventV1()
    event.request_id = id
    event.event = UInt32(ELECTRON_NATIVE_DECISION_COMPLETED)
    event.status = UInt32(status)
    callback?(context, &event)
  }
  func release() {
    releases += 1
    callback = nil
    context = nil
  }
}

extension FakeBrowser {
  static var decisionAPI: ElectronNativeBrowserAPIv1 {
    var table = api
    table.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_NAVIGATION_DECISIONS)
    table.acquire_navigation_decisions = { host, observer, context in
      let state = FakeBrowser.from(host).decisions
      state.acquires += 1
      if state.acquireStatus == UInt32(ELECTRON_NATIVE_BROWSER_OK) {
        state.callback = observer
        state.context = context
      }
      return state.acquireStatus
    }
    table.reply_navigation_decision = { host, id, answer in
      let state = FakeBrowser.from(host).decisions
      state.replies.append((id, answer))
      return state.replyStatus
    }
    table.release_navigation_decisions = { host in
      let state = FakeBrowser.from(host).decisions
      if state.releaseStatus == UInt32(ELECTRON_NATIVE_BROWSER_OK) { state.release() }
      return state.releaseStatus
    }
    table.close = { host in
      FakeBrowser.from(host).decisions.release()
      return FakeBrowser.api.close!(host)
    }
    return table
  }
}

@MainActor private final class DecisionBarrier {
  var continuation: CheckedContinuation<NativeBrowserNavigationDecisionAnswer, Never>?
  func wait() async -> NativeBrowserNavigationDecisionAnswer {
    await withCheckedContinuation { continuation = $0 }
  }
  func finish(_ answer: NativeBrowserNavigationDecisionAnswer) {
    continuation?.resume(returning: answer)
    continuation = nil
  }
}

final class NativeBrowserNavigationDecisionTests: XCTestCase {
  private enum TestError: Error { case timeout, uiFailed }
  @MainActor private func until(_ condition: () -> Bool) async throws {
    let deadline = ContinuousClock.now.advanced(by: .seconds(3))
    while !condition() {
      guard ContinuousClock.now < deadline else { throw TestError.timeout }
      try await Task.sleep(for: .milliseconds(1))
    }
  }

  @MainActor func testMissingDecisionCapabilityAndPointersNeverAcquire() throws {
    let fake = FakeBrowser()
    for mutation: (inout ElectronNativeBrowserAPIv1) -> Void in [
      { $0.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_NAVIGATION_DECISIONS) },
      { $0.acquire_navigation_decisions = nil }, { $0.reply_navigation_decision = nil },
      { $0.release_navigation_decisions = nil }
    ] {
      var api = FakeBrowser.decisionAPI
      mutation(&api)
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
      XCTAssertThrowsError(try client.acquireNavigationDecisions(resolve: { _ in .cancel },
        onCompletion: { _ in }, onFailure: { _, _ in })) {
          XCTAssertEqual($0 as? NativeBrowserClientError, .missingCapability)
        }
      try client.close()
    }
    XCTAssertEqual(fake.decisions.acquires, 0)
  }

  @MainActor func testFailedTakeoverCanBeRetriedButDuplicateOwnershipIsRejected() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
    defer { try? client.close() }
    fake.decisions.acquireStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    XCTAssertThrowsError(try client.acquireNavigationDecisions(resolve: { _ in .cancel },
      onCompletion: { _ in }, onFailure: { _, _ in }))
    fake.decisions.acquireStatus = UInt32(ELECTRON_NATIVE_BROWSER_OK)
    try client.acquireNavigationDecisions(resolve: { _ in .cancel }, onCompletion: { _ in }, onFailure: { _, _ in })
    XCTAssertThrowsError(try client.acquireNavigationDecisions(resolve: { _ in .proceed },
      onCompletion: { _ in }, onFailure: { _, _ in })) {
        XCTAssertEqual(($0 as? NativeBrowserFailure)?.code, UInt32(ELECTRON_NATIVE_BROWSER_BUSY))
      }
    XCTAssertEqual(fake.decisions.acquires, 2)
    try client.releaseNavigationDecisions()
    XCTAssertNil(fake.decisions.context)
    try client.acquireNavigationDecisions(resolve: { _ in .cancel }, onCompletion: { _ in }, onFailure: { _, _ in })
    XCTAssertEqual(fake.decisions.acquires, 3)
  }

  @MainActor func testTypedPayloadCopiedBeforeCallbackReturnsAndExplicitResponses() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
    defer { try? client.close() }
    var seen: [NativeBrowserNavigationDecision] = []
    var completions: [NativeBrowserNavigationDecisionCompletion] = []
    try client.acquireNavigationDecisions(resolve: {
      seen.append($0)
      return $0.kind == .openInApp ? .openedInApp : .proceed
    }, onCompletion: { completions.append($0) }, onFailure: { _, error in XCTFail("\(error)") })
    let first: UInt64 = 9_007_199_254_741_111
    for kind in 1...3 { fake.decisions.request(first + UInt64(kind), kind: kind, state: fake.state) }
    try await until { fake.decisions.replies.count == 3 }
    XCTAssertEqual(seen.count, 3)
    for prompt in seen {
      XCTAssertEqual(prompt.snapshot.modelRevision, fake.state.model_revision)
      XCTAssertEqual(prompt.snapshot.windowSessionID, 77)
      XCTAssertEqual(prompt.document.low, 9_007_199_254_741_000)
      XCTAssertEqual(prompt.webContentsID, 100)
      XCTAssertEqual(prompt.origin, "https://origin.test")
      XCTAssertEqual(prompt.url, "https://app.test/世界")
      XCTAssertEqual(prompt.appID, "app-id")
      XCTAssertEqual(prompt.manifestID, "manifest-id")
      XCTAssertEqual(prompt.name, "App\0世界")
      XCTAssertEqual(prompt.scope, "https://app.test/")
      XCTAssertEqual(prompt.themeColor, "#abcdef")
      XCTAssertEqual(prompt.backgroundColor, "#010203")
      XCTAssertTrue(prompt.isReload)
    }
    let answers = Dictionary(uniqueKeysWithValues: fake.decisions.replies)
    XCTAssertEqual(answers[first + 1], 1)
    XCTAssertEqual(answers[first + 2], 1)
    XCTAssertEqual(answers[first + 3], 2)
    XCTAssertTrue(completions.isEmpty)
    fake.decisions.complete(first + 1)
    XCTAssertEqual(completions.first?.requestID, first + 1)
  }

  @MainActor func testNativeCancellationSuppressesLateUIAnswer() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
    defer { try? client.close() }
    let barrier = DecisionBarrier()
    var completed = false
    try client.acquireNavigationDecisions(resolve: { _ in await barrier.wait() }, onCompletion: {
      XCTAssertEqual($0.status, UInt32(ELECTRON_NATIVE_BROWSER_CANCELLED))
      completed = true
    }, onFailure: { _, error in XCTFail("\(error)") })
    fake.decisions.request(1, state: fake.state)
    try await until { barrier.continuation != nil }
    fake.decisions.complete(1, status: ELECTRON_NATIVE_BROWSER_CANCELLED)
    barrier.finish(.proceed)
    await Task.yield()
    XCTAssertTrue(completed)
    XCTAssertTrue(fake.decisions.replies.isEmpty)
  }

  @MainActor func testReleaseAndCloseCancelSuspendedUIWithoutLateNativeCall() async throws {
    for close in [false, true] {
      let fake = FakeBrowser()
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
      defer { try? client.close() }
      let barrier = DecisionBarrier()
      try client.acquireNavigationDecisions(resolve: { _ in await barrier.wait() },
        onCompletion: { _ in }, onFailure: { _, error in XCTFail("\(error)") })
      fake.decisions.request(1, state: fake.state)
      try await until { barrier.continuation != nil }
      if close { try client.close() } else { try client.releaseNavigationDecisions() }
      barrier.finish(.proceed)
      await Task.yield()
      XCTAssertNil(fake.decisions.context)
      XCTAssertTrue(fake.decisions.replies.isEmpty)
    }
  }

  @MainActor func testBusyReleaseKeepsCallbackAndDecisionAlive() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
    defer { try? client.close() }
    let barrier = DecisionBarrier()
    try client.acquireNavigationDecisions(resolve: { _ in await barrier.wait() },
      onCompletion: { _ in }, onFailure: { _, error in XCTFail("\(error)") })
    fake.decisions.request(1, state: fake.state)
    try await until { barrier.continuation != nil }
    fake.decisions.releaseStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    XCTAssertThrowsError(try client.releaseNavigationDecisions())
    XCTAssertNotNil(fake.decisions.context)
    barrier.finish(.cancel)
    try await until { fake.decisions.replies.count == 1 }
    XCTAssertEqual(fake.decisions.replies[0].1, 0)
    fake.decisions.complete(1)
  }

  @MainActor func testHandlerFailureAndIllegalPwaAnswerAreExplicitAndFailClosed() async throws {
    for illegal in [false, true] {
      let fake = FakeBrowser()
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
      defer { try? client.close() }
      var failures = 0
      try client.acquireNavigationDecisions(resolve: { _ in
        if illegal { return .openedInApp }
        throw TestError.uiFailed
      }, onCompletion: { _ in }, onFailure: { id, _ in XCTAssertEqual(id, 1); failures += 1 })
      fake.decisions.request(1, state: fake.state)
      try await until { fake.decisions.replies.count == 1 }
      XCTAssertEqual(failures, 1)
      XCTAssertEqual(fake.decisions.replies[0].1, 0)
    }
  }

  @MainActor func testRejectedNativeReplyIsReportedWithoutRetry() async throws {
    let fake = FakeBrowser()
    fake.decisions.replyStatus = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION)
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
    defer { try? client.close() }
    var failure: UInt32?
    var completed: UInt32?
    try client.acquireNavigationDecisions(resolve: { _ in .proceed },
      onCompletion: { completed = $0.status },
      onFailure: { _, error in failure = (error as? NativeBrowserFailure)?.code })
    fake.decisions.request(1, state: fake.state)
    try await until { failure != nil }
    XCTAssertEqual(failure, UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION))
    XCTAssertEqual(fake.decisions.replies.count, 1)
    fake.decisions.complete(1, status: ELECTRON_NATIVE_BROWSER_STALE_REVISION)
    XCTAssertEqual(completed, UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION))
  }

  @MainActor func testQueuedNativeReplyWaitsForCompletionWithoutPolling() async throws {
    let fake = FakeBrowser()
    fake.decisions.replyStatus = UInt32(ELECTRON_NATIVE_BROWSER_PENDING)
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
    defer { try? client.close() }
    var completed = false
    try client.acquireNavigationDecisions(resolve: { _ in .proceed },
      onCompletion: { _ in completed = true }, onFailure: { _, error in XCTFail("\(error)") })
    fake.decisions.request(1, state: fake.state)
    try await until { fake.decisions.replies.count == 1 }
    XCTAssertFalse(completed)
    fake.decisions.complete(1)
    XCTAssertTrue(completed)
    XCTAssertEqual(fake.decisions.replies.count, 1)
  }

  @MainActor func testMalformedWireIsRejectedBeforeUIAndDenied() async throws {
    let mutations: [(inout ElectronNativeBrowserDecisionEventV1) -> Void] = [
      { $0.flags = 0xffff }, { $0.kind = 99 }, { $0.reserved = 1 },
      { $0.state.reserved = 1 }, { $0.web_contents_id = -1 },
      { $0.utf8_length = UInt64(ELECTRON_NATIVE_BROWSER_MAX_DECISION_TEXT_BYTES) + 1 },
      { $0.utf8 = nil }, { $0.name.offset = UInt64.max },
      { $0.name.length = UInt64.max }
    ]
    for mutation in mutations {
      let fake = FakeBrowser()
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
      defer { try? client.close() }
      var failures = 0
      try client.acquireNavigationDecisions(resolve: { _ in XCTFail("malformed payload reached UI"); return .proceed },
        onCompletion: { _ in }, onFailure: { _, error in
          XCTAssertEqual(error as? NativeBrowserClientError, .invalidABI); failures += 1
        })
      fake.decisions.request(1, state: fake.state, mutate: mutation)
      try await until { failures != 0 }
      XCTAssertEqual(fake.decisions.replies.count, 1)
      XCTAssertEqual(fake.decisions.replies[0].1, 0)
    }
  }

  @MainActor func testDuplicateRequestCancelsOriginalUIAndDeniesOnce() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
    defer { try? client.close() }
    let barrier = DecisionBarrier()
    var failures = 0
    try client.acquireNavigationDecisions(resolve: { _ in await barrier.wait() },
      onCompletion: { _ in }, onFailure: { _, _ in failures += 1 })
    fake.decisions.request(1, state: fake.state)
    try await until { barrier.continuation != nil }
    fake.decisions.request(1, state: fake.state)
    barrier.finish(.proceed)
    await Task.yield()
    XCTAssertEqual(failures, 1)
    XCTAssertEqual(fake.decisions.replies.count, 1)
    XCTAssertEqual(fake.decisions.replies[0].1, 0)
  }

  @MainActor func testPendingDecisionCountIsBounded() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
    defer { try? client.close() }
    var failures: [UInt64] = []
    try client.acquireNavigationDecisions(resolve: { _ in
      try await Task.sleep(for: .seconds(60))
      return .cancel
    }, onCompletion: { _ in }, onFailure: { id, _ in failures.append(id) })
    for id in 1...17 { fake.decisions.request(UInt64(id), state: fake.state) }
    XCTAssertEqual(failures, [17])
    XCTAssertEqual(fake.decisions.replies.count, 1)
    XCTAssertEqual(fake.decisions.replies[0].0, 17)
    XCTAssertEqual(fake.decisions.replies[0].1, 0)
    try client.releaseNavigationDecisions()
  }

  // Deliberately synchronous: AppKit destruction can occur without any Swift
  // task. Making this test async would hide the observed isolated-deinit crash.
  @MainActor func testSynchronousDeinitOutsideTaskClosesLiveDecisionOwner() throws {
    XCTAssertTrue(Thread.isMainThread)
    withUnsafeCurrentTask { XCTAssertNil($0) }
    let fake = FakeBrowser()
    do {
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
      try client.acquireNavigationDecisions(resolve: { _ in .cancel },
        onCompletion: { _ in }, onFailure: { _, error in XCTFail("\(error)") })
      withExtendedLifetime(client) {}
    }
    XCTAssertEqual(fake.closed, 1)
    XCTAssertNil(fake.decisions.context)
    XCTAssertNil(fake.context)
  }

  @MainActor func testWorkerFinalReleaseCancelsPendingUIOnMainActor() async throws {
    let closed = expectation(description: "main actor teardown")
    let fake = FakeBrowser()
    fake.onClose = { XCTAssertTrue(Thread.isMainThread); closed.fulfill() }
    let barrier = DecisionBarrier()
    var client: NativeBrowserClient? = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
    try client!.acquireNavigationDecisions(resolve: { _ in await barrier.wait() },
      onCompletion: { _ in }, onFailure: { _, error in XCTFail("\(error)") })
    fake.decisions.request(1, state: fake.state)
    try await until { barrier.continuation != nil }
    let worker = Task.detached { [lastOwner = client!] in
      XCTAssertFalse(Thread.isMainThread)
      withExtendedLifetime(lastOwner) {}
    }
    client = nil
    await worker.value
    await fulfillment(of: [closed], timeout: 3)
    barrier.finish(.proceed)
    await Task.yield()
    XCTAssertEqual(fake.closed, 1)
    XCTAssertNil(fake.decisions.context)
    XCTAssertTrue(fake.decisions.replies.isEmpty)
  }

  @MainActor func testMalformedCallbackCanCloseItsOwnClientWithoutLateReply() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.decisionAPI)
    try client.acquireNavigationDecisions(resolve: { _ in XCTFail("invalid UI"); return .proceed },
      onCompletion: { _ in }, onFailure: { _, _ in try! client.close() })
    fake.decisions.request(1, state: fake.state) { $0.flags = UInt32.max }
    XCTAssertEqual(fake.closed, 1)
    XCTAssertNil(fake.decisions.context)
    XCTAssertTrue(fake.decisions.replies.isEmpty)
  }
}
