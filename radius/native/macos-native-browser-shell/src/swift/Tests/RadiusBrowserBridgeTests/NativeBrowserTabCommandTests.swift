import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser
@testable import RadiusBrowserWindow
@testable import RadiusNativeTabs

/// View-free tests of the production binding's menu command dispatcher, through
/// a real window session and controlled ABI. Not Chromium or AppKit runtime proof.
final class NativeBrowserTabCommandTests: XCTestCase {
  private enum Deadline: Error { case exceeded }
  @MainActor private func until(_ condition: () -> Bool) async throws {
    let deadline = ContinuousClock.now.advanced(by: .seconds(3))
    while !condition() {
      guard ContinuousClock.now < deadline else { throw Deadline.exceeded }
      try await Task.sleep(for: .milliseconds(1))
    }
  }

  private var api: ElectronNativeBrowserAPIv1 {
    var table = FakeBrowser.addingLayout(FakeBrowser.navigationCommandAPI)
    let viewport = FakeBrowser.viewportAPI, close = FakeBrowser.closingAPI
    table.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_VIEWPORTS |
      ELECTRON_NATIVE_BROWSER_CAP_PIN | ELECTRON_NATIVE_BROWSER_CAP_CLOSE)
    table.acquire_viewports = viewport.acquire_viewports
    table.read_viewport_state = viewport.read_viewport_state
    table.read_viewport = viewport.read_viewport
    table.present_viewports = viewport.present_viewports
    table.focus_viewport = viewport.focus_viewport
    table.set_pinned = FakeBrowser.pinAPI.set_pinned
    table.close = close.close; table.close_tab = close.close_tab
    table.reply_close = close.reply_close; table.cancel_close = close.cancel_close
    return table
  }

  @MainActor private func session(_ fake: FakeBrowser, api table: ElectronNativeBrowserAPIv1? = nil,
    confirm: @escaping @MainActor @Sendable (NativeBrowserBeforeUnloadPrompt) async -> Bool = { _ in false }
  ) async throws -> NativeBrowserWindowSession {
    fake.state.tab_count = 2
    fake.mutateCatalog = { [unowned fake] in $0.view.pointee.state = fake.state }
    let session = try NativeBrowserWindowSession(
      client: NativeBrowserClient(nativeContentView: fake.nativeView, api: table ?? api),
      confirmClose: confirm, resolveNavigation: { _ in .cancel },
      onDecisionCompletion: { _ in }, onDecisionFailure: { _, _ in })
    try session.start()
    try await until { session.observation != nil }
    return session
  }

  @MainActor func testOnlyPinUnpinAndMenuCloseAreConsumed() async throws {
    let fake = FakeBrowser(), session = try await session(fake)
    let shown = try XCTUnwrap(session.observation)
    for id in [100, 101] {
      for (command, expected) in [(RadiusNativeTabCommand.pin, RadiusNativeTabCommandMutation.Operation.pin(true)),
        (.unpin, .pin(false)), (.close, .close)] {
        let mutation = try XCTUnwrap(RadiusNativeTabCommandMutation(.tabCommand(tabId: id, command: command), from: shown))
        XCTAssertEqual(mutation.operation, expected)
        XCTAssertEqual(mutation.webContentsID, Int32(id))
        XCTAssertEqual(mutation.observation, shown)
      }
    }
    for command in [RadiusNativeTabCommand.duplicate, .newTabRight, .newGroup, .renameTab,
      .mute, .unmute, .split, .separateSplit, .moveLeft, .moveRight, .closeOthers, .closeToRight] {
      XCTAssertNil(try RadiusNativeTabCommandMutation(.tabCommand(tabId: 100, command: command), from: shown))
    }
    XCTAssertNil(try RadiusNativeTabCommandMutation(.closeTab(tabId: 100), from: shown))
    XCTAssertNil(try RadiusNativeTabCommandMutation(.groupCommand(groupId: "g", command: .closeGroup), from: shown))
    XCTAssertTrue(fake.pin.commands.isEmpty); XCTAssertEqual(fake.closing.calls, 0)
    try await session.shutdown()
  }

  @MainActor func testMissingOrNonNativeTargetsFailBeforeAnyMutation() async throws {
    let fake = FakeBrowser(), session = try await session(fake)
    let shown = try XCTUnwrap(session.observation)
    for id in [-1, 0, 102, Int(Int32.max) + 1, Int.max] {
      for command in [RadiusNativeTabCommand.pin, .unpin, .close] {
        XCTAssertThrowsError(try RadiusNativeTabCommandMutation(.tabCommand(tabId: id, command: command), from: shown)) {
          XCTAssertEqual($0 as? RadiusNativeBrowserBindingError, .stalePresentation)
        }
      }
    }
    XCTAssertTrue(fake.pin.commands.isEmpty); XCTAssertEqual(fake.closing.calls, 0)
    try await session.shutdown()
  }

  @MainActor func testPinUnpinKeepOriginalFencesAndNativeDefaultPlacement() async throws {
    let fake = FakeBrowser(), session = try await session(fake)
    let shown = try XCTUnwrap(session.observation)
    for command in [RadiusNativeTabCommand.pin, .unpin] {
      let mutation = try XCTUnwrap(RadiusNativeTabCommandMutation(.tabCommand(tabId: 101, command: command), from: shown))
      fake.state.model_revision += 1; fake.state.layout_revision += 1
      let outcome = try await mutation.execute(in: session)
      XCTAssertTrue(outcome.succeeded)
      let sent = try XCTUnwrap(fake.pin.commands.last)
      XCTAssertEqual(sent.expected_model_revision, shown.snapshot.modelRevision)
      XCTAssertEqual(sent.expected_layout_revision, shown.snapshot.layoutRevision)
      XCTAssertEqual(sent.web_contents_id, 101); XCTAssertEqual(sent.index, -1)
      XCTAssertEqual(sent.flags, command == .pin ? UInt32(ELECTRON_NATIVE_PIN_PINNED) : 0)
      XCTAssertEqual(sent.reserved, 0)
    }
    XCTAssertEqual(fake.pin.commands.count, 2)
    XCTAssertEqual(fake.activations, 0); XCTAssertEqual(fake.createCalls, 0)
    // Neither the receipt nor the requested pin state invents catalog flags.
    XCTAssertEqual(session.observation?.catalog.tabs.map(\.flags), shown.catalog.tabs.map(\.flags))
    try await session.shutdown()
  }

  @MainActor func testRejectedOrPartialPinNeverRetries() async throws {
    let fake = FakeBrowser(), session = try await session(fake)
    let shown = try XCTUnwrap(session.observation)
    for (status, changed) in [(ELECTRON_NATIVE_BROWSER_STALE_REVISION, UInt32(0)),
      (ELECTRON_NATIVE_BROWSER_MUTATION_FAILED, UInt32(1))] {
      fake.pin.status = UInt32(status); fake.pin.changed = changed
      let mutation = try XCTUnwrap(RadiusNativeTabCommandMutation(.tabCommand(tabId: 100, command: .pin), from: shown))
      let outcome = try await mutation.execute(in: session)
      XCTAssertFalse(outcome.succeeded); XCTAssertEqual(outcome.changed, changed == 1)
    }
    XCTAssertEqual(fake.pin.commands.count, 2); XCTAssertEqual(fake.activations, 0)
    try await session.shutdown()
  }

  @MainActor func testMissingCapabilityOrEntryPointNeverUsesAnotherOperation() async throws {
    for command in [RadiusNativeTabCommand.pin, .unpin, .close] {
      for removeFlag in [true, false] {
        let fake = FakeBrowser()
        var table = api
        if command == .close {
          if removeFlag { table.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_CLOSE) }
          else { table.close_tab = nil }
        } else {
          if removeFlag { table.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_PIN) }
          else { table.set_pinned = nil }
        }
        let session = try await session(fake, api: table)
        let mutation = try XCTUnwrap(RadiusNativeTabCommandMutation(.tabCommand(tabId: 100, command: command),
          from: XCTUnwrap(session.observation)))
        do { _ = try await mutation.execute(in: session); XCTFail("missing capability accepted") }
        catch { XCTAssertEqual(error as? NativeBrowserClientError, .missingCapability) }
        XCTAssertTrue(fake.pin.commands.isEmpty); XCTAssertEqual(fake.closing.calls, 0)
        XCTAssertEqual(fake.activations, 0); XCTAssertEqual(fake.createCalls, 0)
        try await session.shutdown()
      }
    }
  }

  @MainActor func testCloseUsesNativeBeforeUnloadAndRetainsShownFences() async throws {
    for allow in [false, true] {
      let fake = FakeBrowser()
      var prompts = 0
      let session = try await session(fake, confirm: { prompt in
        prompts += 1
        XCTAssertEqual(prompt.webContentsID, 101); XCTAssertEqual(prompt.windowSessionID, 77)
        return allow
      })
      let shown = try XCTUnwrap(session.observation)
      let mutation = try XCTUnwrap(RadiusNativeTabCommandMutation(.tabCommand(tabId: 101, command: .close), from: shown))
      fake.state.model_revision += 1; fake.state.layout_revision += 1
      let operation = Task { @MainActor in try await mutation.execute(in: session) }
      try await until { fake.closing.callback != nil }
      XCTAssertEqual(fake.closing.command?.expected_model_revision, shown.snapshot.modelRevision)
      XCTAssertEqual(fake.closing.command?.expected_layout_revision, shown.snapshot.layoutRevision)
      XCTAssertEqual(fake.closing.command?.web_contents_id, 101)
      fake.closing.prompt(state: fake.state)
      try await until { !fake.closing.replies.isEmpty }
      XCTAssertEqual(prompts, 1); XCTAssertEqual(fake.closing.replies[0].1, allow ? 1 : 0)
      fake.closing.complete(allow ? ELECTRON_NATIVE_BROWSER_OK : ELECTRON_NATIVE_BROWSER_BEFOREUNLOAD_CANCELLED,
        state: fake.state, changed: allow)
      let outcome = try await operation.value
      XCTAssertEqual(outcome.succeeded, allow); XCTAssertEqual(outcome.changed, allow)
      XCTAssertEqual(fake.closing.calls, 1); XCTAssertTrue(fake.pin.commands.isEmpty)
      try await session.shutdown()
    }
  }

  @MainActor func testCancelledMenuCloseDrainsNativeCompletion() async throws {
    let fake = FakeBrowser(), session = try await session(fake)
    let mutation = try XCTUnwrap(RadiusNativeTabCommandMutation(.tabCommand(tabId: 101, command: .close),
      from: XCTUnwrap(session.observation)))
    let operation = Task { @MainActor in try await mutation.execute(in: session) }
    try await until { fake.closing.callback != nil }
    operation.cancel()
    try await until { fake.closing.cancellationCalls == 1 }
    XCTAssertNotNil(fake.closing.context)
    fake.closing.complete(ELECTRON_NATIVE_BROWSER_CANCELLED, state: fake.state)
    let outcome = try await operation.value
    XCTAssertEqual(outcome.status, UInt32(ELECTRON_NATIVE_BROWSER_CANCELLED))
    XCTAssertFalse(outcome.changed); XCTAssertEqual(fake.closing.calls, 1)
    try await session.shutdown()
    XCTAssertNil(fake.closing.context)
  }

  @MainActor func testStoppedOwnerCannotRunPreviouslyCapturedCommand() async throws {
    let fake = FakeBrowser(), session = try await session(fake)
    let shown = try XCTUnwrap(session.observation)
    let commands = try [RadiusNativeTabCommand.pin, .unpin, .close].map {
      try XCTUnwrap(RadiusNativeTabCommandMutation(.tabCommand(tabId: 101, command: $0), from: shown))
    }
    try await session.shutdown()
    for command in commands {
      do { _ = try await command.execute(in: session); XCTFail("stopped owner accepted command") }
      catch { XCTAssertEqual(error as? NativeBrowserWindowSessionError, .notRunning) }
    }
    XCTAssertTrue(fake.pin.commands.isEmpty); XCTAssertEqual(fake.closing.calls, 0)
  }
}
