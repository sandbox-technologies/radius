import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

// Marshaling/lifetime double only. Real placement, focus and exclusive native
// ownership are verified in the linked engine/window fixture.
final class FakeViewports {
  var state = ElectronNativeBrowserViewportStateV1(revision: 9_007_199_254_741_099, count: 0, owned: 0)
  var acquireStatus = UInt32(ELECTRON_NATIVE_BROWSER_OK)
  var forcedStatus: UInt32?
  var forcedChanged: Bool?
  var mismatchStatus = false
  var malformedRead: ElectronNativeBrowserViewportV1?
  var acquired = 0
  var presentations = 0
  var focuses = 0
  var blurs = 0
  var receivedID: UInt64?
  var receivedModel: UInt64?
  var receivedLayout: UInt64?
  var receivedViewport: UInt64?
  var received: [ElectronNativeBrowserViewportV1] = []
  var receivedV2: [ElectronNativeBrowserViewportV2] = []
  var focused: ElectronNativeBrowserFocusV1?
  var blurred: ElectronNativeBrowserBlurV1?
  var blurReceipt: ElectronNativeBrowserViewportResultV1?
  var receipt: ElectronNativeBrowserViewportResultV1?
}

extension FakeBrowser {
  static var roundedViewportAPI: ElectronNativeBrowserAPIv1 {
    var table = viewportAPI
    table.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_VIEWPORT_CORNERS)
    table.read_viewport_v2 = { handle, id, output in
      guard let value = FakeBrowser.from(handle).viewports.receivedV2.first(where: { $0.viewport.web_contents_id == id }) else {
        return UInt32(ELECTRON_NATIVE_BROWSER_UNAVAILABLE)
      }
      output?.pointee = value
      return UInt32(ELECTRON_NATIVE_BROWSER_OK)
    }
    table.present_viewports_v2 = { handle, input, output in
      let command = input!.pointee
      let values = Array(UnsafeBufferPointer(start: command.viewports, count: Int(command.count)))
      FakeBrowser.from(handle).viewports.receivedV2 = values
      return values.map(\.viewport).withUnsafeBufferPointer { buffer in
        var legacy = ElectronNativeBrowserPresentV1(command_id: command.command_id,
          expected_model_revision: command.expected_model_revision,
          expected_layout_revision: command.expected_layout_revision,
          expected_viewport_revision: command.expected_viewport_revision,
          viewports: buffer.baseAddress, count: command.count)
        return FakeBrowser.viewportAPI.present_viewports!(handle, &legacy, output)
      }
    }
    return table
  }

  static var viewportAPI: ElectronNativeBrowserAPIv1 {
    var table = api
    table.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_VIEWPORTS)
    table.close = { handle in
      let fake = FakeBrowser.from(handle)
      fake.viewports.state.owned = 0
      fake.viewports.state.count = 0
      return FakeBrowser.api.close!(handle)
    }
    table.acquire_viewports = { handle, output in
      let fake = FakeBrowser.from(handle).viewports
      fake.acquired += 1
      if fake.acquireStatus == UInt32(ELECTRON_NATIVE_BROWSER_OK) { fake.state.owned = 1 }
      output?.pointee = fake.state
      return fake.acquireStatus
    }
    table.read_viewport_state = { handle, output in
      output?.pointee = FakeBrowser.from(handle).viewports.state
      return UInt32(ELECTRON_NATIVE_BROWSER_OK)
    }
    table.read_viewport = { handle, id, output in
      let fake = FakeBrowser.from(handle).viewports
      guard let value = fake.malformedRead ?? fake.received.first(where: { $0.web_contents_id == id }) else {
        return UInt32(ELECTRON_NATIVE_BROWSER_UNAVAILABLE)
      }
      output?.pointee = value
      return UInt32(ELECTRON_NATIVE_BROWSER_OK)
    }
    table.present_viewports = { handle, input, output in
      let fake = FakeBrowser.from(handle)
      let viewport = fake.viewports
      let command = input!.pointee
      viewport.presentations += 1
      if viewport.receivedID == command.command_id, var receipt = viewport.receipt {
        receipt.command.replayed = 1
        output?.pointee = receipt
        return receipt.command.status
      }
      viewport.receivedID = command.command_id
      viewport.receivedModel = command.expected_model_revision
      viewport.receivedLayout = command.expected_layout_revision
      viewport.receivedViewport = command.expected_viewport_revision
      viewport.received = Array(UnsafeBufferPointer(start: command.viewports, count: Int(command.count)))
      let status = viewport.forcedStatus ?? UInt32(ELECTRON_NATIVE_BROWSER_OK)
      let changed = viewport.forcedChanged ?? (status == UInt32(ELECTRON_NATIVE_BROWSER_OK))
      if changed { viewport.state.revision += 1; viewport.state.count = UInt32(command.count) }
      let result = ElectronNativeBrowserViewportResultV1(command: .init(status: status,
        changed: changed ? 1 : 0, replayed: 0, reserved: 0,
        state: status == UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED) ? .init() : fake.state),
        viewport: status == UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED) ? .init() : viewport.state)
      viewport.receipt = result
      output?.pointee = result
      return viewport.mismatchStatus ? UInt32(ELECTRON_NATIVE_BROWSER_UNAVAILABLE) : status
    }
    table.focus_viewport = { handle, input, output in
      let fake = FakeBrowser.from(handle)
      let viewport = fake.viewports
      viewport.focuses += 1
      viewport.focused = input!.pointee
      let status = viewport.forcedStatus ?? UInt32(ELECTRON_NATIVE_BROWSER_OK)
      output?.pointee = .init(command: .init(status: status,
        changed: status == UInt32(ELECTRON_NATIVE_BROWSER_OK) ? 1 : 0,
        replayed: 0, reserved: 0, state: fake.state), viewport: viewport.state)
      return status
    }
    return table
  }
}

final class NativeBrowserViewportTests: XCTestCase {
  private let frame = NativeBrowserViewport(webContentsID: 100, x: 12, y: 40, width: 501, height: 603)

  @MainActor func testRoundedViewportRoundTripsAndClearsThroughTheVersionedAPI() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.roundedViewportAPI)
    defer { try? client.close() }
    let snapshot = try client.readSnapshot()
    _ = try client.acquireViewportOwnership()
    for corners in [NativeBrowserViewportCorners(radius: 10),
      .init(topLeft: 0, topRight: 0, bottomRight: 9, bottomLeft: 9), .square] {
      let value = NativeBrowserViewport(webContentsID: 100, x: 20, y: 30, width: 500, height: 400, corners: corners)
      let request = try client.presentation([value], expecting: snapshot, viewportState: client.readViewportSnapshot())
      XCTAssertTrue(try client.execute(request).succeeded)
      XCTAssertEqual(try client.readViewport(for: 100), value)
      XCTAssertEqual(fake.viewports.receivedV2.count, 1)
      XCTAssertEqual(fake.viewports.receivedModel, snapshot.modelRevision)
    }
    XCTAssertEqual(fake.viewports.presentations, 3)
  }

  @MainActor func testRoundingFailsExplicitlyOnOlderRuntimeWithoutConsumingAnID() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.viewportAPI)
    defer { try? client.close() }
    let lease = try client.acquireViewportOwnership(), snapshot = try client.readSnapshot()
    let rounded = NativeBrowserViewport(webContentsID: 100, x: 0, y: 0, width: 50, height: 50, corners: .init(radius: 10))
    XCTAssertThrowsError(try client.presentation([rounded], expecting: snapshot, viewportState: lease)) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .missingCapability)
    }
    let request = try client.presentation([frame], expecting: snapshot, viewportState: lease)
    XCTAssertEqual(request.commandID, 1)
    XCTAssertEqual(fake.viewports.presentations, 0)
  }

  func testV2RejectsOutOfRangeCornersAndPreservesTheV1RecordLayout() throws {
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserViewportV1>.size, 24)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserPresentV1>.size, 48)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserViewportV2>.size, 40)
    var wire = frame.wireV2
    wire.bottom_right = 4097
    XCTAssertThrowsError(try NativeBrowserViewport(wire))
    wire.bottom_right = 4096
    XCTAssertEqual(try NativeBrowserViewport(wire).corners.bottomRight, 4096)
  }

  @MainActor func testOldAPITableIsCopiedWithoutReadingTheNewTail() throws {
    var old = FakeBrowser.viewportAPI
    old.struct_size = UInt32(NativeBrowserClient.minimumAPISize)
    let storage = UnsafeMutableRawPointer.allocate(byteCount: Int(old.struct_size), alignment: 8)
    defer { storage.deallocate() }
    withUnsafeBytes(of: &old) { bytes in
      storage.copyMemory(from: bytes.baseAddress!, byteCount: NativeBrowserClient.minimumAPISize)
    }
    let copied = try NativeBrowserClient.copyAPI(storage.assumingMemoryBound(to: ElectronNativeBrowserAPIv1.self))
    XCTAssertEqual(copied.struct_size, 376)
    XCTAssertNil(copied.read_viewport_v2)
    XCTAssertNil(copied.present_viewports_v2)
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: copied)
    defer { try? client.close() }
    let request = try client.presentation([frame], expecting: client.readSnapshot(), viewportState: client.acquireViewportOwnership())
    XCTAssertTrue(try client.execute(request).succeeded)
  }

  @MainActor func testCapabilityFailureHasNoRendererFallback() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
    defer { try? client.close() }
    XCTAssertThrowsError(try client.acquireViewportOwnership()) { XCTAssertEqual($0 as? NativeBrowserClientError, .missingCapability) }
    XCTAssertEqual(fake.viewports.acquired, 0)
  }

  @MainActor func testOwnedGeometryCopiesArgumentsAndReplaysOriginalPresentationState() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.viewportAPI)
    defer { try? client.close() }
    let initial = try client.acquireViewportOwnership()
    XCTAssertTrue(initial.ownsLease)
    XCTAssertEqual(initial.revision, 9_007_199_254_741_099)
    let repeated = try client.acquireViewportOwnership()
    XCTAssertEqual(initial, repeated)
    var frames = [frame]
    let request = try client.presentation(frames, expecting: client.readSnapshot(), viewportState: initial)
    frames.removeAll()
    XCTAssertEqual(request.viewports, [frame])
    let result = try client.execute(request)
    XCTAssertTrue(result.succeeded && result.command.changed)
    XCTAssertEqual(fake.viewports.receivedModel, fake.state.model_revision)
    XCTAssertEqual(fake.viewports.receivedLayout, 28)
    XCTAssertEqual(fake.viewports.receivedViewport, initial.revision)
    XCTAssertEqual(result.viewport?.revision, initial.revision + 1)
    XCTAssertEqual(try client.readViewport(for: 100), frame)
    fake.viewports.state.revision += 50
    let replay = try client.execute(request)
    XCTAssertTrue(replay.succeeded && replay.command.replayed)
    XCTAssertEqual(replay.viewport?.revision, initial.revision + 1)
    XCTAssertEqual(try client.readViewportSnapshot().revision, initial.revision + 51)
    try client.close()
    XCTAssertEqual(fake.viewports.state.owned, 0)
    XCTAssertEqual(fake.viewports.state.count, 0)
  }

  @MainActor func testPresentationAndFocusShareTheBrowserCommandSequence() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.viewportAPI)
    defer { try? client.close() }
    let snapshot = try client.readSnapshot()
    let activation = try client.activation(of: 100, expecting: snapshot)
    let lease = try client.acquireViewportOwnership()
    let presentation = try client.presentation([frame], expecting: snapshot, viewportState: lease)
    let result = try client.execute(presentation)
    let focus = try client.focusingViewport(100, expecting: snapshot, viewportState: result.viewport!)
    XCTAssertEqual([activation.commandID, presentation.commandID, focus.commandID], [1, 2, 3])
    let focused = try client.execute(focus)
    XCTAssertTrue(focused.succeeded)
    XCTAssertEqual(fake.viewports.focused?.web_contents_id, 100)
    XCTAssertEqual(fake.viewports.focused?.expected_viewport_revision, result.viewport?.revision)
    XCTAssertEqual(fake.viewports.focused?.reserved, 0)
    let empty = try client.presentation([], expecting: snapshot, viewportState: client.readViewportSnapshot())
    XCTAssertTrue(try client.execute(empty).succeeded)
    XCTAssertTrue(fake.viewports.received.isEmpty)
  }

  @MainActor func testValidationDoesNotConsumeACommandIDOrCallNativePresentation() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.viewportAPI)
    defer { try? client.close() }
    let lease = try client.acquireViewportOwnership()
    let snapshot = try client.readSnapshot()
    let invalid: [[NativeBrowserViewport]] = [
      [.init(webContentsID: 0, x: 0, y: 0, width: 1, height: 1)],
      [.init(webContentsID: 100, x: 0, y: 0, width: -1, height: 1)],
      [.init(webContentsID: 100, x: 0, y: 0, width: 0, height: 1)],
      [.init(webContentsID: 100, x: .max, y: 0, width: 1, height: 1)],
      [frame, frame], Array(repeating: frame, count: Int(ELECTRON_NATIVE_BROWSER_MAX_VIEWPORTS) + 1)
    ]
    for frames in invalid {
      XCTAssertThrowsError(try client.presentation(frames, expecting: snapshot, viewportState: lease)) {
        XCTAssertEqual(($0 as? NativeBrowserFailure)?.code, UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT))
      }
    }
    XCTAssertEqual(fake.viewports.presentations, 0)
    let hidden = NativeBrowserViewport(webContentsID: 100, x: 0, y: 0, width: 0, height: 0, visible: false)
    let request = try client.presentation([hidden], expecting: snapshot, viewportState: lease)
    XCTAssertEqual(request.commandID, 1)
    XCTAssertTrue(try client.execute(request).succeeded)
  }

  @MainActor func testForeignRequestsAndSnapshotsNeverCrossNativeHandles() async throws {
    let fake = FakeBrowser(), otherFake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.viewportAPI)
    let other = try NativeBrowserClient(nativeContentView: otherFake.nativeView, api: FakeBrowser.viewportAPI)
    defer { try? client.close(); try? other.close() }
    let lease = try client.acquireViewportOwnership()
    let snapshot = try client.readSnapshot()
    let request = try client.presentation([frame], expecting: snapshot, viewportState: lease)
    XCTAssertThrowsError(try other.execute(request)) { XCTAssertEqual($0 as? NativeBrowserClientError, .wrongClient) }
    XCTAssertThrowsError(try other.presentation([frame], expecting: snapshot, viewportState: lease)) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .wrongClient)
    }
    let ownLease = try other.acquireViewportOwnership()
    XCTAssertThrowsError(try other.presentation([frame], expecting: snapshot, viewportState: ownLease)) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .wrongClient)
    }
    XCTAssertEqual(otherFake.viewports.presentations, 0)
  }

  @MainActor func testLeaseConflictAndUnownedSnapshotDoNotStealOwnership() async throws {
    let fake = FakeBrowser()
    fake.viewports.acquireStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.viewportAPI)
    defer { try? client.close() }
    XCTAssertThrowsError(try client.acquireViewportOwnership()) {
      XCTAssertEqual(($0 as? NativeBrowserFailure)?.code, UInt32(ELECTRON_NATIVE_BROWSER_BUSY))
    }
    let unowned = try client.readViewportSnapshot()
    XCTAssertFalse(unowned.ownsLease)
    XCTAssertThrowsError(try client.presentation([frame], expecting: client.readSnapshot(), viewportState: unowned)) {
      XCTAssertEqual(($0 as? NativeBrowserFailure)?.code, UInt32(ELECTRON_NATIVE_BROWSER_BUSY))
    }
    XCTAssertEqual(fake.viewports.presentations, 0)
  }

  @MainActor func testStaleReceiptAndWindowLossAfterCommitRemainDistinct() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.viewportAPI)
    defer { try? client.close() }
    let lease = try client.acquireViewportOwnership()
    let request = try client.presentation([frame], expecting: client.readSnapshot(), viewportState: lease)
    fake.viewports.forcedStatus = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION)
    let stale = try client.execute(request)
    XCTAssertFalse(stale.command.changed)
    XCTAssertEqual(stale.command.status, UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION))
    let replay = try client.execute(request)
    XCTAssertTrue(replay.command.replayed)
    let next = try client.presentation([frame], expecting: client.readSnapshot(), viewportState: lease)
    fake.viewports.forcedStatus = UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED)
    fake.viewports.forcedChanged = true
    let closed = try client.execute(next)
    XCTAssertTrue(closed.command.changed)
    XCTAssertEqual(closed.command.status, UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED))
    XCTAssertNil(closed.command.snapshot)
    XCTAssertNil(closed.viewport)
  }

  @MainActor func testMalformedNativeViewportAndStatusAreRejected() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.viewportAPI)
    defer { try? client.close() }
    let lease = try client.acquireViewportOwnership()
    for value in [
      ElectronNativeBrowserViewportV1(web_contents_id: 101, x: 0, y: 0, width: 1, height: 1, flags: 1),
      .init(web_contents_id: 100, x: 0, y: 0, width: 1, height: 1, flags: 2),
      .init(web_contents_id: 100, x: 0, y: 0, width: -1, height: 1, flags: 1)
    ] {
      fake.viewports.malformedRead = value
      XCTAssertThrowsError(try client.readViewport(for: 100)) { XCTAssertEqual($0 as? NativeBrowserClientError, .invalidABI) }
    }
    let request = try client.presentation([frame], expecting: client.readSnapshot(), viewportState: lease)
    fake.viewports.mismatchStatus = true
    XCTAssertThrowsError(try client.execute(request)) { XCTAssertEqual($0 as? NativeBrowserClientError, .invalidABI) }
    fake.viewports.state.owned = 2
    XCTAssertThrowsError(try client.readViewportSnapshot()) { XCTAssertEqual($0 as? NativeBrowserClientError, .invalidABI) }
    try client.close()
    XCTAssertThrowsError(try client.readViewportSnapshot()) { XCTAssertEqual($0 as? NativeBrowserClientError, .closed) }
  }
}
