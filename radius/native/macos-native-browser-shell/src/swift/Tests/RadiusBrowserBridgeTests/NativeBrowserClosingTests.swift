import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

// Explicitly controlled ABI double: no claim about Chromium beforeunload or
// committed tab membership. The linked probe covers those native behaviors.
final class FakeClosing {
  var command: ElectronNativeBrowserCloseV1?
  var callback: ElectronNativeBrowserCloseObserverV1?
  var context: UnsafeMutableRawPointer?
  var calls = 0
  var cancellationCalls = 0
  var cancellationStatus = UInt32(ELECTRON_NATIVE_BROWSER_OK)
  var replies: [(UInt64, UInt32)] = []
  var synchronous: ElectronNativeBrowserCommandResultV1?

  func prompt(state: ElectronNativeBrowserStateV1) {
    var event = ElectronNativeBrowserCloseEventV1(command_id: command!.command_id,
      kind: UInt32(ELECTRON_NATIVE_CLOSE_CONFIRMATION_REQUIRED), reserved: 0,
      result: ElectronNativeBrowserCommandResultV1(status: UInt32(ELECTRON_NATIVE_BROWSER_PENDING),
        changed: 0, replayed: 0, reserved: 0, state: state))
    callback?(context, &event)
  }

  func complete(_ status: Int, state: ElectronNativeBrowserStateV1, changed: Bool = false) {
    var event = ElectronNativeBrowserCloseEventV1(command_id: command!.command_id,
      kind: UInt32(ELECTRON_NATIVE_CLOSE_COMPLETED), reserved: 0,
      result: ElectronNativeBrowserCommandResultV1(status: UInt32(status),
        changed: changed ? 1 : 0, replayed: 0, reserved: 0, state: state))
    let deliver = callback
    let borrowed = context
    callback = nil
    context = nil
    synchronous = event.result
    synchronous?.replayed = 1
    deliver?(borrowed, &event)
  }
}

extension FakeBrowser {
  static var closingAPI: ElectronNativeBrowserAPIv1 {
    var table = api
    table.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_CLOSE)
    table.close = { handle in
      let fake = FakeBrowser.from(handle)
      guard fake.closing.callback == nil else { return UInt32(ELECTRON_NATIVE_BROWSER_BUSY) }
      return FakeBrowser.api.close!(handle)
    }
    table.close_tab = { handle, command, callback, context, output in
      let fake = FakeBrowser.from(handle)
      let closing = fake.closing
      closing.calls += 1
      closing.command = command!.pointee
      if let result = closing.synchronous {
        output?.pointee = result
        return result.status
      }
      closing.callback = callback
      closing.context = context
      output?.pointee = ElectronNativeBrowserCommandResultV1(status: UInt32(ELECTRON_NATIVE_BROWSER_PENDING),
        changed: 0, replayed: 0, reserved: 0, state: fake.state)
      return UInt32(ELECTRON_NATIVE_BROWSER_PENDING)
    }
    table.reply_close = { handle, id, allow in
      FakeBrowser.from(handle).closing.replies.append((id, allow))
      return UInt32(ELECTRON_NATIVE_BROWSER_OK)
    }
    table.cancel_close = { handle, _ in
      let closing = FakeBrowser.from(handle).closing
      closing.cancellationCalls += 1
      return closing.cancellationStatus
    }
    return table
  }
}

@MainActor private final class ConfirmationBarrier {
  var continuation: CheckedContinuation<Bool, Never>?
  func wait() async -> Bool { await withCheckedContinuation { continuation = $0 } }
  func finish(_ allow: Bool) { continuation?.resume(returning: allow); continuation = nil }
}

final class NativeBrowserClosingTests: XCTestCase {
  @MainActor private func until(_ condition: () -> Bool) async throws {
    let deadline = ContinuousClock.now.advanced(by: .seconds(3))
    while !condition() {
      guard ContinuousClock.now < deadline else { throw TestDeadline.exceeded }
      try await Task.sleep(for: .milliseconds(1))
    }
  }
  private enum TestDeadline: Error { case exceeded }

  @MainActor func testMissingCloseCapabilityDoesNotFallback() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
    defer { try? client.close() }
    XCTAssertThrowsError(try client.closing(100, expecting: client.readSnapshot())) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .missingCapability)
    }
    XCTAssertEqual(fake.closing.calls, 0)
  }

  @MainActor func testPendingConfirmationMarshalingExplicitCloseAndReplay() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.closingAPI)
    defer { try? client.close() }
    let request = try client.closing(100, expecting: client.readSnapshot())
    let operation = Task { @MainActor in
      try await client.execute(request) { prompt in
        XCTAssertEqual(prompt.commandID, request.commandID)
        XCTAssertEqual(prompt.webContentsID, 100)
        XCTAssertEqual(prompt.windowSessionID, 77)
        return true
      }
    }
    try await until { fake.closing.callback != nil }
    XCTAssertEqual(fake.closing.command?.expected_model_revision, fake.state.model_revision)
    XCTAssertEqual(fake.closing.command?.expected_layout_revision, 28)
    XCTAssertEqual(fake.closing.command?.reserved, 0)
    XCTAssertThrowsError(try client.close()) { XCTAssertEqual(($0 as? NativeBrowserFailure)?.code, UInt32(ELECTRON_NATIVE_BROWSER_BUSY)) }
    XCTAssertNotNil(fake.context)
    XCTAssertTrue(fake.closing.replies.isEmpty)
    let duplicate = try await client.execute(request) { _ in XCTFail("duplicate prompted"); return true }
    XCTAssertEqual(duplicate.status, UInt32(ELECTRON_NATIVE_BROWSER_BUSY))
    XCTAssertEqual(fake.closing.calls, 1)
    fake.closing.prompt(state: fake.state)
    try await until { fake.closing.replies.count == 1 }
    XCTAssertEqual(fake.closing.replies[0].0, request.commandID)
    XCTAssertEqual(fake.closing.replies[0].1, 1)
    fake.closing.complete(ELECTRON_NATIVE_BROWSER_OK, state: fake.state, changed: true)
    let result = try await operation.value
    XCTAssertTrue(result.succeeded && result.changed && !result.replayed)
    let replay = try await client.execute(request) { _ in XCTFail("replay prompted"); return false }
    XCTAssertTrue(replay.succeeded && replay.changed && replay.replayed)
    XCTAssertEqual(fake.closing.calls, 2)
    try client.close()
    XCTAssertNil(fake.context)
    XCTAssertEqual(fake.closed, 1)
  }

  @MainActor func testSequentialNativePromptsEachRequireAnExplicitReply() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.closingAPI)
    defer { try? client.close() }
    let request = try client.closing(100, expecting: client.readSnapshot())
    var confirmations = 0
    let operation = Task { @MainActor in
      try await client.execute(request) { _ in confirmations += 1; return true }
    }
    try await until { fake.closing.callback != nil }
    for count in 1...2 {
      fake.closing.prompt(state: fake.state)
      try await until { fake.closing.replies.count == count }
    }
    XCTAssertEqual(confirmations, 2)
    XCTAssertEqual(fake.closing.cancellationCalls, 0)
    fake.closing.complete(ELECTRON_NATIVE_BROWSER_OK, state: fake.state, changed: true)
    let result = try await operation.value
    XCTAssertTrue(result.succeeded && result.changed)
  }

  @MainActor func testRejectBeforeUnloadIsNotReportedAsMutation() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.closingAPI)
    defer { try? client.close() }
    let request = try client.closing(100, expecting: client.readSnapshot())
    let operation = Task { @MainActor in try await client.execute(request) { _ in false } }
    try await until { fake.closing.callback != nil }
    fake.closing.prompt(state: fake.state)
    try await until { !fake.closing.replies.isEmpty }
    XCTAssertEqual(fake.closing.replies[0].1, 0)
    fake.closing.complete(ELECTRON_NATIVE_BROWSER_BEFOREUNLOAD_CANCELLED, state: fake.state)
    let result = try await operation.value
    XCTAssertEqual(result.status, UInt32(ELECTRON_NATIVE_BROWSER_BEFOREUNLOAD_CANCELLED))
    XCTAssertFalse(result.changed)
  }

  @MainActor func testTaskCancellationDrainsActualCompletionAndIgnoresLateConfirmation() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.closingAPI)
    defer { try? client.close() }
    let barrier = ConfirmationBarrier()
    let request = try client.closing(100, expecting: client.readSnapshot())
    let operation = Task { @MainActor in try await client.execute(request) { _ in await barrier.wait() } }
    try await until { fake.closing.callback != nil }
    fake.closing.prompt(state: fake.state)
    try await until { barrier.continuation != nil }
    operation.cancel()
    try await until { fake.closing.cancellationCalls == 1 }
    XCTAssertNotNil(fake.closing.context)
    fake.closing.complete(ELECTRON_NATIVE_BROWSER_CANCELLED, state: fake.state)
    let result = try await operation.value
    XCTAssertEqual(result.status, UInt32(ELECTRON_NATIVE_BROWSER_CANCELLED))
    XCTAssertFalse(result.changed)
    barrier.finish(true)
    await Task.yield()
    XCTAssertTrue(fake.closing.replies.isEmpty)
  }

  @MainActor func testShutdownWaitsForTerminalCallbackAndCoalescesCallers() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.closingAPI)
    let request = try client.closing(100, expecting: client.readSnapshot())
    let operation = Task { @MainActor in try await client.execute(request) { _ in false } }
    try await until { fake.closing.callback != nil }
    let shutdown = Task { @MainActor in try await client.shutdown() }
    let secondShutdown = Task { @MainActor in try await client.shutdown() }
    try await until { fake.closing.cancellationCalls == 1 }
    XCTAssertEqual(fake.closed, 0)
    XCTAssertThrowsError(try client.closing(100, expecting: client.readSnapshot())) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .closed)
    }
    fake.closing.complete(ELECTRON_NATIVE_BROWSER_CANCELLED, state: fake.state)
    _ = try await operation.value
    try await shutdown.value
    try await secondShutdown.value
    XCTAssertEqual(fake.closed, 1)
    XCTAssertNil(fake.context)
    XCTAssertNil(fake.closing.context)
  }

  @MainActor func testTooLateCancellationPreservesCommittedChangeEvenWhenWindowClosed() async throws {
    let fake = FakeBrowser()
    fake.closing.cancellationStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.closingAPI)
    defer { try? client.close() }
    let request = try client.closing(100, expecting: client.readSnapshot())
    let operation = Task { @MainActor in try await client.execute(request) { _ in true } }
    try await until { fake.closing.callback != nil }
    XCTAssertFalse(try client.cancel(request))
    fake.closing.complete(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED, state: .init(), changed: true)
    let result = try await operation.value
    XCTAssertEqual(result.status, UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED))
    XCTAssertTrue(result.changed)
    XCTAssertNil(result.snapshot)
  }

  @MainActor func testSynchronousRejectionAndForeignOwnerNeverConfirm() async throws {
    let fake = FakeBrowser()
    fake.closing.synchronous = .init(status: UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION),
      changed: 0, replayed: 0, reserved: 0, state: fake.state)
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.closingAPI)
    defer { try? client.close() }
    let request = try client.closing(100, expecting: client.readSnapshot())
    let result = try await client.execute(request) { _ in XCTFail("rejection prompted"); return true }
    XCTAssertEqual(result.status, UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION))
    XCTAssertFalse(result.changed)
    let otherFake = FakeBrowser()
    let other = try NativeBrowserClient(nativeContentView: otherFake.nativeView, api: FakeBrowser.closingAPI)
    defer { try? other.close() }
    do {
      _ = try await other.execute(request) { _ in XCTFail("foreign request prompted"); return true }
      XCTFail("foreign request accepted")
    } catch { XCTAssertEqual(error as? NativeBrowserClientError, .wrongClient) }
    XCTAssertEqual(otherFake.closing.calls, 0)
    XCTAssertThrowsError(try other.cancel(request)) { XCTAssertEqual($0 as? NativeBrowserClientError, .wrongClient) }
  }

  @MainActor func testPendingOperationRetainsClientUntilNativeCompletion() async throws {
    let fake = FakeBrowser()
    let closed = expectation(description: "client released on main actor after native completion")
    fake.onClose = { XCTAssertTrue(Thread.isMainThread); closed.fulfill() }
    var client: NativeBrowserClient? = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.closingAPI)
    let request = try client!.closing(100, expecting: client!.readSnapshot())
    let operation = Task.detached { [owner = client!] in
      try await owner.execute(request) { _ in false }
    }
    try await until { fake.closing.callback != nil }
    client = nil
    XCTAssertEqual(fake.closed, 0)
    fake.closing.complete(ELECTRON_NATIVE_BROWSER_CANCELLED, state: fake.state)
    _ = try await operation.value
    await fulfillment(of: [closed], timeout: 3)
    XCTAssertEqual(fake.closed, 1)
  }
}
