import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

final class FakeGrouping {
  var calls: [ElectronNativeBrowserGroupMoveV1] = []
  var status: UInt32 = 0, changed: UInt32 = 1, replayed: UInt32 = 0, reserved: UInt32 = 0
  var returnedStatus: UInt32?
}
extension FakeBrowser {
  static var groupingAPI: ElectronNativeBrowserAPIv1 {
    var api = Self.api
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_MOVE)
    api.move_to_group = {host,input,output in
      let fake = FakeBrowser.from(host), control = fake.grouping
      control.calls.append(input!.pointee)
      output?.pointee = .init(status:control.status,changed:control.changed,replayed:control.replayed,
        reserved:control.reserved,state:fake.state)
      return control.returnedStatus ?? control.status
    }
    return api
  }
}
final class NativeBrowserGroupingTests: XCTestCase {
  @MainActor func testOwnedShownFencesGroupAndSharedSequence() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.groupingAPI)
    defer {try? client.close()}
    let shown = try client.readSnapshot()
    let request = try client.grouping(103,into:7,at:4,expecting:shown)
    fake.state.model_revision += 9
    XCTAssertTrue(try client.execute(request).succeeded)
    let received = try XCTUnwrap(fake.grouping.calls.last)
    XCTAssertEqual(received.command_id,1)
    XCTAssertEqual(received.expected_model_revision,shown.modelRevision)
    XCTAssertEqual(received.expected_layout_revision,shown.layoutRevision)
    XCTAssertEqual(received.web_contents_id,103);XCTAssertEqual(received.native_group_id,7)
    XCTAssertEqual(received.index,4);XCTAssertEqual(received.reserved,0)
    XCTAssertEqual(try client.activation(of:100,expecting:shown).commandID,2)
    fake.grouping.replayed = 1
    XCTAssertTrue(try client.execute(request).replayed)
    XCTAssertEqual(fake.grouping.calls.last?.command_id,1)
    _ = try client.execute(client.grouping(103,into:nil,at:8,expecting:shown))
    XCTAssertEqual(fake.grouping.calls.last?.native_group_id,-1)
  }

  @MainActor func testInvalidInputDoesNotAllocateOrCallNative() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.groupingAPI)
    defer {try? client.close()}
    let shown = try client.readSnapshot()
    for id:Int32 in [0,-1] {XCTAssertThrowsError(try client.grouping(id,into:7,at:0,expecting:shown))}
    for group:Int32 in [0,-1] {XCTAssertThrowsError(try client.grouping(100,into:group,at:0,expecting:shown))}
    XCTAssertThrowsError(try client.grouping(100,into:7,at:-1,expecting:shown))
    XCTAssertTrue(fake.grouping.calls.isEmpty)
    XCTAssertEqual(try client.grouping(100,into:7,at:0,expecting:shown).commandID,1)
  }

  @MainActor func testMissingCapabilityOrPointerRejectWithoutFallback() throws {
    for flag in [true,false] {
      let fake = FakeBrowser();var api = FakeBrowser.groupingAPI
      if flag {api.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_MOVE)}
      else {api.move_to_group = nil}
      let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:api)
      defer {try? client.close()}
      XCTAssertThrowsError(try client.grouping(100,into:7,at:0,expecting:client.readSnapshot())) {
        XCTAssertEqual($0 as? NativeBrowserClientError,.missingCapability)
      }
      XCTAssertTrue(fake.grouping.calls.isEmpty)
    }
  }

  @MainActor func testForeignAndClosedOwnerReject() throws {
    let a = FakeBrowser(), b = FakeBrowser()
    let one = try NativeBrowserClient(nativeContentView:a.nativeView,api:FakeBrowser.groupingAPI)
    let two = try NativeBrowserClient(nativeContentView:b.nativeView,api:FakeBrowser.groupingAPI)
    defer {try? one.close();try? two.close()}
    let shown = try one.readSnapshot(), request = try one.grouping(100,into:7,at:0,expecting:one.readSnapshot())
    XCTAssertThrowsError(try two.grouping(100,into:7,at:0,expecting:shown))
    XCTAssertThrowsError(try two.execute(request))
    try one.close();XCTAssertThrowsError(try one.execute(request))
    XCTAssertTrue(a.grouping.calls.isEmpty && b.grouping.calls.isEmpty)
  }

  @MainActor func testPartialFailureAndStaleReceiptsAreNotRetried() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.groupingAPI)
    defer {try? client.close()}
    let request = try client.grouping(100,into:7,at:0,expecting:client.readSnapshot())
    fake.grouping.status = UInt32(ELECTRON_NATIVE_BROWSER_MUTATION_FAILED)
    let result = try client.execute(request)
    XCTAssertFalse(result.succeeded);XCTAssertTrue(result.changed);XCTAssertEqual(fake.grouping.calls.count,1)
    fake.grouping.status = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION);fake.grouping.changed = 0
    let stale = try client.execute(request)
    XCTAssertFalse(stale.succeeded);XCTAssertFalse(stale.changed);XCTAssertEqual(fake.grouping.calls.count,2)
  }

  @MainActor func testMalformedABIReceiptRejects() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.groupingAPI)
    defer {try? client.close()}
    let request = try client.grouping(100,into:7,at:0,expecting:client.readSnapshot())
    fake.grouping.returnedStatus = 5;XCTAssertThrowsError(try client.execute(request))
    fake.grouping.returnedStatus = nil;fake.grouping.changed = 2;XCTAssertThrowsError(try client.execute(request))
    fake.grouping.changed = 1;fake.grouping.reserved = 1;XCTAssertThrowsError(try client.execute(request))
  }

  func testAppendOnlyABI() {
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserGroupMoveV1>.size,40)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.move_to_group),272)
    XCTAssertGreaterThanOrEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.size,280)
  }
}
