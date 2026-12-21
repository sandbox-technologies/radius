import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

final class FakePin {
  var commands: [ElectronNativeBrowserPinV1] = []
  var status: UInt32 = 0, changed: UInt32 = 1, replayed: UInt32 = 0, reserved: UInt32 = 0
  var returnedStatus: UInt32?
}
extension FakeBrowser {
  static var pinAPI: ElectronNativeBrowserAPIv1 {
    var api = Self.api
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_PIN)
    api.set_pinned = { host, input, output in
      let fake = FakeBrowser.from(host), control = fake.pin
      control.commands.append(input!.pointee)
      output?.pointee = .init(status: control.status, changed: control.changed,
        replayed: control.replayed, reserved: control.reserved, state: fake.state)
      return control.returnedStatus ?? control.status
    }
    return api
  }
}
final class NativeBrowserPinningTests: XCTestCase {
  @MainActor func testExactShownFencesOwnedRequestAndSharedSequence() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.pinAPI)
    defer { try? client.close() }
    let shown = try client.readSnapshot()
    let request = try client.pinning(103, pinned: true, at: 7, expecting: shown)
    fake.state.model_revision += 12
    XCTAssertTrue(try client.execute(request).succeeded)
    let received = try XCTUnwrap(fake.pin.commands.last)
    XCTAssertEqual(received.command_id, 1)
    XCTAssertEqual(received.expected_model_revision, shown.modelRevision)
    XCTAssertEqual(received.expected_layout_revision, shown.layoutRevision)
    XCTAssertEqual(received.web_contents_id, 103)
    XCTAssertEqual(received.index, 7)
    XCTAssertEqual(received.flags, UInt32(ELECTRON_NATIVE_PIN_PINNED))
    XCTAssertEqual(received.reserved, 0)
    XCTAssertEqual(try client.activation(of: 100, expecting: shown).commandID, 2)
    fake.pin.replayed = 1
    XCTAssertTrue(try client.execute(request).replayed)
    XCTAssertEqual(fake.pin.commands.last?.command_id, 1)
    let unpin = try client.pinning(103, pinned: false, expecting: shown)
    _ = try client.execute(unpin)
    XCTAssertEqual(fake.pin.commands.last?.index, -1)
    XCTAssertEqual(fake.pin.commands.last?.flags, 0)
  }

  @MainActor func testInvalidInputDoesNotConsumeSequenceOrCallNative() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.pinAPI)
    defer { try? client.close() }
    let shown = try client.readSnapshot()
    for id: Int32 in [0,-1] { XCTAssertThrowsError(try client.pinning(id,pinned:true,expecting:shown)) }
    XCTAssertThrowsError(try client.pinning(100,pinned:false,at:-1,expecting:shown))
    XCTAssertTrue(fake.pin.commands.isEmpty)
    XCTAssertEqual(try client.pinning(100,pinned:false,expecting:shown).commandID,1)
  }

  @MainActor func testMissingCapabilityOrEntryPointNeverFallsBack() throws {
    for removeFlag in [true,false] {
      let fake = FakeBrowser()
      var api = FakeBrowser.pinAPI
      if removeFlag { api.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_PIN) }
      else { api.set_pinned = nil }
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
      defer { try? client.close() }
      XCTAssertThrowsError(try client.pinning(100,pinned:true,expecting:client.readSnapshot())) {
        XCTAssertEqual($0 as? NativeBrowserClientError,.missingCapability)
      }
      XCTAssertTrue(fake.pin.commands.isEmpty)
    }
  }

  @MainActor func testForeignSnapshotRequestAndClosedOwnerReject() throws {
    let a = FakeBrowser(), b = FakeBrowser()
    let one = try NativeBrowserClient(nativeContentView:a.nativeView,api:FakeBrowser.pinAPI)
    let two = try NativeBrowserClient(nativeContentView:b.nativeView,api:FakeBrowser.pinAPI)
    defer { try? one.close(); try? two.close() }
    let shown = try one.readSnapshot(), request = try one.pinning(100,pinned:true,expecting:one.readSnapshot())
    XCTAssertThrowsError(try two.pinning(100,pinned:true,expecting:shown))
    XCTAssertThrowsError(try two.execute(request))
    try one.close()
    XCTAssertThrowsError(try one.execute(request))
    XCTAssertTrue(a.pin.commands.isEmpty && b.pin.commands.isEmpty)
  }

  @MainActor func testFailureAfterMutationIsPreservedWithoutRetry() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.pinAPI)
    defer { try? client.close() }
    fake.pin.status = UInt32(ELECTRON_NATIVE_BROWSER_MUTATION_FAILED)
    let request = try client.pinning(100,pinned:true,expecting:client.readSnapshot())
    let result = try client.execute(request)
    XCTAssertFalse(result.succeeded); XCTAssertTrue(result.changed)
    XCTAssertEqual(fake.pin.commands.count,1)
  }

  @MainActor func testMalformedReceiptFailsClosed() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.pinAPI)
    defer { try? client.close() }
    let request = try client.pinning(100,pinned:true,expecting:client.readSnapshot())
    fake.pin.returnedStatus = 5
    XCTAssertThrowsError(try client.execute(request))
    fake.pin.returnedStatus = nil; fake.pin.changed = 2
    XCTAssertThrowsError(try client.execute(request))
    fake.pin.changed = 1; fake.pin.reserved = 1
    XCTAssertThrowsError(try client.execute(request))
  }

  func testAppendOnlyABI() {
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserPinV1>.size,40)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.set_pinned),264)
    XCTAssertGreaterThanOrEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.size,272)
  }
}
