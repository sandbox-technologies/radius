import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

// ABI-double coverage: no claim about AppKit, renderer focus or menu delivery.
extension FakeBrowser {
  static var blurAPI: ElectronNativeBrowserAPIv1 {
    var table = viewportAPI
    table.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_VIEWPORT_BLUR)
    table.blur_viewport = { handle, input, output in
      let fake = FakeBrowser.from(handle)
      let viewport = fake.viewports
      let command = input!.pointee
      viewport.blurs += 1
      if viewport.blurred?.command_id == command.command_id,
         var receipt = viewport.blurReceipt {
        receipt.command.replayed = 1
        output?.pointee = receipt
        return receipt.command.status
      }
      viewport.blurred = command
      let status = viewport.forcedStatus ?? UInt32(ELECTRON_NATIVE_BROWSER_OK)
      let closed = status == UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED)
      let changed = viewport.forcedChanged ?? (status == UInt32(ELECTRON_NATIVE_BROWSER_OK))
      let result = ElectronNativeBrowserViewportResultV1(command: .init(status: status,
        changed: changed ? 1 : 0, replayed: 0, reserved: 0,
        state: closed ? .init() : fake.state), viewport: closed ? .init() : viewport.state)
      viewport.blurReceipt = result
      output?.pointee = result
      return viewport.mismatchStatus ? UInt32(ELECTRON_NATIVE_BROWSER_UNAVAILABLE) : status
    }
    return table
  }
}

final class NativeBrowserBlurTests: XCTestCase {
  @MainActor func testBlurUsesExactFencesAndSharedSequenceWithoutRequestingPresentationOrSelection() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.blurAPI)
    defer { try? client.close() }
    let snapshot = try client.readSnapshot()
    let lease = try client.acquireViewportOwnership()
    let activation = try client.activation(of: 100, expecting: snapshot)
    let focus = try client.focusingViewport(100, expecting: snapshot, viewportState: lease)
    let blur = try client.blurringViewport(100, expecting: snapshot, viewportState: lease)
    XCTAssertEqual([activation.commandID, focus.commandID, blur.commandID], [1, 2, 3])
    let outcome = try client.execute(blur)
    XCTAssertTrue(outcome.succeeded && outcome.command.changed)
    XCTAssertEqual(outcome.viewport, lease)
    XCTAssertEqual(fake.viewports.blurred?.command_id, 3)
    XCTAssertEqual(fake.viewports.blurred?.web_contents_id, 100)
    XCTAssertEqual(fake.viewports.blurred?.expected_model_revision, snapshot.modelRevision)
    XCTAssertEqual(fake.viewports.blurred?.expected_layout_revision, snapshot.layoutRevision)
    XCTAssertEqual(fake.viewports.blurred?.expected_viewport_revision, 9_007_199_254_741_099)
    XCTAssertEqual(fake.viewports.blurred?.reserved, 0)
    XCTAssertEqual(fake.viewports.presentations, 0)
    XCTAssertEqual(fake.viewports.focuses, 0)
    XCTAssertEqual(try client.readSnapshot(), snapshot)
  }

  @MainActor func testReplayKeepsOriginalReceiptAfterLaterFocusAndViewportChange() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.blurAPI)
    defer { try? client.close() }
    let snapshot = try client.readSnapshot()
    let lease = try client.acquireViewportOwnership()
    let blur = try client.blurringViewport(100, expecting: snapshot, viewportState: lease)
    let original = try client.execute(blur)
    fake.viewports.state.revision += 17
    fake.viewports.state.count = 2
    let focus = try client.focusingViewport(100, expecting: snapshot, viewportState: client.readViewportSnapshot())
    XCTAssertTrue(try client.execute(focus).succeeded)
    let replay = try client.execute(blur)
    XCTAssertTrue(replay.command.replayed)
    XCTAssertEqual(replay.viewport, original.viewport)
    XCTAssertEqual(try client.readViewportSnapshot().revision, lease.revision + 17)
    XCTAssertEqual(fake.viewports.focuses, 1)
  }

  @MainActor func testForeignOwnershipInvalidInputAndUnownedLeaseFailBeforeNativeCallOrIDAllocation() async throws {
    let fake = FakeBrowser(), otherFake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.blurAPI)
    let other = try NativeBrowserClient(nativeContentView: otherFake.nativeView, api: FakeBrowser.blurAPI)
    defer { try? client.close(); try? other.close() }
    let snapshot = try client.readSnapshot(), otherSnapshot = try other.readSnapshot()
    let unowned = try client.readViewportSnapshot()
    XCTAssertThrowsError(try client.blurringViewport(100, expecting: snapshot, viewportState: unowned)) {
      XCTAssertEqual(($0 as? NativeBrowserFailure)?.code, UInt32(ELECTRON_NATIVE_BROWSER_BUSY))
    }
    let lease = try client.acquireViewportOwnership(), otherLease = try other.acquireViewportOwnership()
    for id in [Int32(0), -1, .min] {
      XCTAssertThrowsError(try client.blurringViewport(id, expecting: snapshot, viewportState: lease)) {
        XCTAssertEqual(($0 as? NativeBrowserFailure)?.code, UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT))
      }
    }
    XCTAssertThrowsError(try client.blurringViewport(100, expecting: otherSnapshot, viewportState: lease)) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .wrongClient)
    }
    XCTAssertThrowsError(try client.blurringViewport(100, expecting: snapshot, viewportState: otherLease)) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .wrongClient)
    }
    let blur = try client.blurringViewport(100, expecting: snapshot, viewportState: lease)
    XCTAssertEqual(blur.commandID, 1)
    XCTAssertThrowsError(try other.execute(blur)) { XCTAssertEqual($0 as? NativeBrowserClientError, .wrongClient) }
    XCTAssertEqual(fake.viewports.blurs, 0)
    XCTAssertEqual(otherFake.viewports.blurs, 0)
  }

  @MainActor func testMissingBlurCapabilityOrFunctionNeverFallsBackToFocusOrPresentation() async throws {
    for missing in 0..<3 {
      let fake = FakeBrowser()
      var api = FakeBrowser.blurAPI
      if missing == 0 { api.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_VIEWPORT_BLUR) }
      if missing == 1 { api.blur_viewport = nil }
      if missing == 2 { api.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_VIEWPORTS) }
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
      defer { try? client.close() }
      let snapshot = try client.readSnapshot()
      let lease = try NativeBrowserViewportSnapshot(.init(revision: 1, count: 1, owned: 1),
        owner: client.viewportClientIdentity)
      XCTAssertThrowsError(try client.blurringViewport(100, expecting: snapshot, viewportState: lease)) {
        XCTAssertEqual($0 as? NativeBrowserClientError, .missingCapability)
      }
      let request = NativeBrowserViewportBlur(owner: client.viewportClientIdentity, commandID: 1,
        modelRevision: snapshot.modelRevision, layoutRevision: snapshot.layoutRevision,
        viewportRevision: 1, webContentsID: 100)
      XCTAssertThrowsError(try client.execute(request)) { XCTAssertEqual($0 as? NativeBrowserClientError, .missingCapability) }
      XCTAssertEqual(try client.activation(of: 100, expecting: snapshot).commandID, 1)
      XCTAssertEqual(fake.viewports.blurs + fake.viewports.focuses + fake.viewports.presentations, 0)
    }
  }

  @MainActor func testNativeFailuresAndClosureAfterInputChangeRemainExplicit() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.blurAPI)
    defer { try? client.close() }
    let snapshot = try client.readSnapshot(), lease = try client.acquireViewportOwnership()
    for status in [ELECTRON_NATIVE_BROWSER_STALE_REVISION, ELECTRON_NATIVE_BROWSER_WRONG_WINDOW,
                   ELECTRON_NATIVE_BROWSER_UNAVAILABLE, ELECTRON_NATIVE_BROWSER_BUSY,
                   ELECTRON_NATIVE_BROWSER_COMMAND_CONFLICT, ELECTRON_NATIVE_BROWSER_COMMAND_EXPIRED] {
      fake.viewports.forcedStatus = UInt32(status)
      let command = try client.blurringViewport(100, expecting: snapshot, viewportState: lease)
      let result = try client.execute(command)
      XCTAssertEqual(result.command.status, UInt32(status))
      XCTAssertFalse(result.succeeded || result.command.changed)
    }
    fake.viewports.forcedStatus = UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED)
    fake.viewports.forcedChanged = true
    let closed = try client.execute(client.blurringViewport(100, expecting: snapshot, viewportState: lease))
    XCTAssertTrue(closed.command.changed)
    XCTAssertEqual(closed.command.status, UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED))
    XCTAssertNil(closed.command.snapshot)
    XCTAssertNil(closed.viewport)
  }

  @MainActor func testMalformedReplyAndClosedClientCannotAppearSuccessful() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.blurAPI)
    defer { try? client.close() }
    let snapshot = try client.readSnapshot(), lease = try client.acquireViewportOwnership()
    fake.viewports.mismatchStatus = true
    let malformed = try client.blurringViewport(100, expecting: snapshot, viewportState: lease)
    XCTAssertThrowsError(try client.execute(malformed)) { XCTAssertEqual($0 as? NativeBrowserClientError, .invalidABI) }
    fake.viewports.mismatchStatus = false
    fake.viewports.state.owned = 0
    XCTAssertThrowsError(try client.execute(client.blurringViewport(100, expecting: snapshot, viewportState: lease))) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .invalidABI)
    }
    let command = try client.blurringViewport(100, expecting: snapshot, viewportState: lease)
    let calls = fake.viewports.blurs
    try client.close()
    XCTAssertThrowsError(try client.execute(command)) { XCTAssertEqual($0 as? NativeBrowserClientError, .closed) }
    XCTAssertThrowsError(try client.blurringViewport(100, expecting: snapshot, viewportState: lease)) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .closed)
    }
    XCTAssertEqual(fake.viewports.blurs, calls)
  }
}
