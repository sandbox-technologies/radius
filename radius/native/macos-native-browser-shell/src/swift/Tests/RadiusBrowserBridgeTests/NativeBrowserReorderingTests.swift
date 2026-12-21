import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

final class FakeReorder {
  var calls = 0
  var id: UInt64 = 0, model: UInt64 = 0, layout: UInt64 = 0
  var ids: [Int32] = [], index: Int32 = -1
  var status: UInt32 = 0, changed: UInt32 = 1, replayed: UInt32 = 0
  var returnedStatus: UInt32?
}

extension FakeBrowser {
  static var reorderAPI: ElectronNativeBrowserAPIv1 {
    var api = Self.api
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_REORDER)
    api.reorder_tabs = { host, input, output in
      let fake = FakeBrowser.from(host), command = input!.pointee, control = fake.reorder
      control.calls += 1
      control.id = command.command_id
      control.model = command.expected_model_revision
      control.layout = command.expected_layout_revision
      control.ids = Array(UnsafeBufferPointer(start: command.web_contents_ids, count: Int(command.count)))
      control.index = command.index
      output?.pointee = .init(status: control.status, changed: control.changed,
        replayed: control.replayed, reserved: 0, state: fake.state)
      return control.returnedStatus ?? control.status
    }
    return api
  }
}

final class NativeBrowserReorderingTests: XCTestCase {
  @MainActor func testOwnedArgumentsExactFencesAndSharedSequence() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.reorderAPI)
    defer { try? client.close() }
    let shown = try client.readSnapshot()
    var ids: [Int32] = [103, 101]
    let request = try client.reordering(ids, to: 7, expecting: shown)
    ids[0] = 999
    fake.state.model_revision += 9
    let receipt = try client.execute(request)
    XCTAssertTrue(receipt.succeeded)
    XCTAssertTrue(receipt.changed)
    XCTAssertEqual(fake.reorder.ids, [103,101])
    XCTAssertEqual(fake.reorder.index, 7)
    XCTAssertEqual(fake.reorder.id, 1)
    XCTAssertEqual(fake.reorder.model, 9_007_199_254_740_999)
    XCTAssertEqual(fake.reorder.layout, 28)
    XCTAssertEqual(try client.activation(of: 100, expecting: shown).commandID, 2)
    fake.reorder.replayed = 1
    XCTAssertTrue(try client.execute(request).replayed)
    XCTAssertEqual(fake.reorder.id, 1)
  }

  @MainActor func testInvalidArgumentsDoNotAllocateOrDispatch() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.reorderAPI)
    defer { try? client.close() }
    let shown = try client.readSnapshot()
    for ids: [Int32] in [[], [0], [-1], [100,100], Array(1...4097)] {
      XCTAssertThrowsError(try client.reordering(ids, to: 0, expecting: shown))
    }
    XCTAssertThrowsError(try client.reordering([100], to: -1, expecting: shown))
    XCTAssertEqual(fake.reorder.calls, 0)
    XCTAssertEqual(try client.reordering([100], to: 0, expecting: shown).commandID, 1)
  }

  @MainActor func testMissingCapabilityAndPointerFailWithoutFallback() throws {
    for removeFlag in [true, false] {
      let fake = FakeBrowser()
      var api = FakeBrowser.reorderAPI
      if removeFlag { api.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_REORDER) }
      else { api.reorder_tabs = nil }
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
      defer { try? client.close() }
      XCTAssertThrowsError(try client.reordering([100], to: 0, expecting: client.readSnapshot())) {
        XCTAssertEqual($0 as? NativeBrowserClientError, .missingCapability)
      }
      XCTAssertEqual(fake.reorder.calls, 0)
    }
  }

  @MainActor func testForeignRequestsSnapshotsAndClosedHandleReject() throws {
    let a = FakeBrowser(), b = FakeBrowser()
    let first = try NativeBrowserClient(nativeContentView: a.nativeView, api: FakeBrowser.reorderAPI)
    let second = try NativeBrowserClient(nativeContentView: b.nativeView, api: FakeBrowser.reorderAPI)
    defer { try? first.close(); try? second.close() }
    let snapshot = try first.readSnapshot()
    let request = try first.reordering([100], to: 0, expecting: snapshot)
    XCTAssertThrowsError(try second.execute(request))
    XCTAssertThrowsError(try second.reordering([100], to: 0, expecting: snapshot))
    try first.close()
    XCTAssertThrowsError(try first.execute(request))
    XCTAssertEqual(a.reorder.calls + b.reorder.calls, 0)
  }

  @MainActor func testPostMutationFailureIsNotRetriedOrHidden() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.reorderAPI)
    defer { try? client.close() }
    fake.reorder.status = UInt32(ELECTRON_NATIVE_BROWSER_MUTATION_FAILED)
    let request = try client.reordering([100], to: 0, expecting: client.readSnapshot())
    let receipt = try client.execute(request)
    XCTAssertFalse(receipt.succeeded)
    XCTAssertTrue(receipt.changed)
    XCTAssertEqual(fake.reorder.calls, 1)
    fake.reorder.status = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION)
    fake.reorder.changed = 0
    XCTAssertFalse(try client.execute(request).changed)
    XCTAssertEqual(fake.reorder.calls, 2)
  }

  @MainActor func testInconsistentABIReceiptIsRejected() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.reorderAPI)
    defer { try? client.close() }
    let request = try client.reordering([100], to: 0, expecting: client.readSnapshot())
    fake.reorder.returnedStatus = 5
    XCTAssertThrowsError(try client.execute(request))
    fake.reorder.returnedStatus = nil
    fake.reorder.changed = 2
    XCTAssertThrowsError(try client.execute(request))
  }

  func testAppendOnlyABI() {
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserReorderV1>.size, 48)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.reorder_tabs), 256)
    XCTAssertGreaterThanOrEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.size, 264)
  }
}
