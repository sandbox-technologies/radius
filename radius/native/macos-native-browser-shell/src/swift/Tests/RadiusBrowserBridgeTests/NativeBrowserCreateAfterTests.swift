import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

struct ReceivedCreateAfter: Equatable {
  let create: ReceivedCreation
  let anchor: Int32
  let reserved: UInt32
}
final class FakeCreateAfter {
  var calls = [ReceivedCreateAfter]()
  var mutations = 0
  var status = UInt32(ELECTRON_NATIVE_BROWSER_OK)
  var committedID: Int32?
  var last: ReceivedCreateAfter?
  var receipt: ElectronNativeBrowserCreateResultV1?
  var mutateResult: ((inout ElectronNativeBrowserCreateResultV1) -> Void)?
}
extension FakeBrowser {
  static func addingCreateAfter(_ base: ElectronNativeBrowserAPIv1) -> ElectronNativeBrowserAPIv1 {
    var api = base
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_CREATE_AFTER)
    api.create_tab_after = { host, input, output in
      let fake = FakeBrowser.from(host), control = fake.createAfter
      let relative = input!.pointee, c = relative.create
      let received = ReceivedCreateAfter(create: .init(id:c.command_id,
        model:c.expected_model_revision,layout:c.expected_layout_revision,
        url:String(decoding:UnsafeBufferPointer(start:c.url,count:Int(c.url_length)),as:UTF8.self),
        index:c.index,opener:c.opener_web_contents_id,group:c.native_group_id,flags:c.flags),
        anchor:relative.after_web_contents_id,reserved:relative.reserved)
      control.calls.append(received)
      if control.last == received, var receipt = control.receipt {
        receipt.command.replayed = 1
        output?.pointee = receipt
        return receipt.command.status
      }
      let id = control.committedID ?? (control.status == UInt32(ELECTRON_NATIVE_BROWSER_OK)
        ? 2000 + Int32(control.mutations) : -1)
      if id > 0 {
        control.mutations += 1
        fake.state.tab_count += 1
        fake.state.model_revision += 1
        if c.flags & UInt32(ELECTRON_NATIVE_CREATE_ACTIVE) != 0 { fake.state.active_web_contents_id = id }
      }
      var result = ElectronNativeBrowserCreateResultV1(command:.init(status:control.status,
        changed:id > 0 ? 1 : 0,replayed:0,reserved:0,state:fake.state),
        created_web_contents_id:id,reserved:0)
      control.mutateResult?(&result)
      control.last = received
      control.receipt = result
      output?.pointee = result
      return control.status
    }
    return api
  }
}

final class NativeBrowserCreateAfterTests: XCTestCase {
  @MainActor func testOwnedAnchorContentAndSharedSequenceWithReplay() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,
      api:FakeBrowser.addingCreateAfter(FakeBrowser.api))
    defer {try? client.close()}
    let shown = try client.readSnapshot()
    let plain = try client.creation(.init(),expecting:shown)
    XCTAssertEqual(plain.commandID,1)
    var options = NativeBrowserCreateOptions(url:"about:blank#工作",openerWebContentsID:101,active:false,muted:true)
    let request = try client.creation(options,after:100,expecting:shown)
    XCTAssertEqual(request.commandID,2)
    XCTAssertEqual(request.afterWebContentsID,100)
    options.url = "about:blank#changed"
    options.openerWebContentsID = nil
    let result = try client.execute(request)
    XCTAssertTrue(result.succeeded)
    XCTAssertEqual(result.createdWebContentsID,2000)
    let received = try XCTUnwrap(fake.createAfter.calls.first)
    XCTAssertEqual(received.anchor,100)
    XCTAssertEqual(received.reserved,0)
    XCTAssertEqual(received.create.url,"about:blank#工作")
    XCTAssertEqual(received.create.opener,101)
    XCTAssertEqual(received.create.group,-1)
    XCTAssertEqual(received.create.index,-1)
    XCTAssertEqual(received.create.flags,UInt32(ELECTRON_NATIVE_CREATE_MUTED))
    XCTAssertEqual(received.create.model,shown.modelRevision)
    XCTAssertEqual(received.create.layout,shown.layoutRevision)
    fake.state.model_revision += 10
    let replay = try client.execute(request)
    XCTAssertTrue(replay.command.replayed)
    XCTAssertEqual(replay.createdWebContentsID,2000)
    XCTAssertEqual(fake.createAfter.mutations,1)
    XCTAssertEqual(fake.createCalls,0)
    XCTAssertEqual(try client.creation(.init(),expecting:shown).commandID,3)
  }

  @MainActor func testInvalidAnchorsAndConflictingPlacementDoNotConsumeID() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,
      api:FakeBrowser.addingCreateAfter(FakeBrowser.api))
    defer {try? client.close()}
    let shown = try client.readSnapshot()
    for anchor: Int32 in [-1,0] {
      XCTAssertThrowsError(try client.creation(.init(),after:anchor,expecting:shown))
    }
    for options: NativeBrowserCreateOptions in [
      .init(index:0),.init(nativeGroupID:42),.init(pinned:true),
      .init(url:""),.init(url:"about:blank\0bad"),.init(openerWebContentsID:0)
    ] {
      XCTAssertThrowsError(try client.creation(options,after:100,expecting:shown))
    }
    XCTAssertTrue(fake.createAfter.calls.isEmpty)
    XCTAssertEqual(fake.createCalls,0)
    XCTAssertEqual(try client.creation(.init(),after:100,expecting:shown).commandID,1)
  }

  @MainActor func testCapabilityAndFunctionAreRequiredWithoutOrdinaryFallback() throws {
    for missingFlag in [true,false] {
      let fake = FakeBrowser()
      var api = FakeBrowser.addingCreateAfter(FakeBrowser.api)
      if missingFlag {api.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_CREATE_AFTER)}
      else {api.create_tab_after = nil}
      let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:api)
      defer {try? client.close()}
      let shown = try client.readSnapshot()
      XCTAssertThrowsError(try client.creation(.init(),after:100,expecting:shown)) {
        XCTAssertEqual($0 as? NativeBrowserClientError,.missingCapability)
      }
      XCTAssertEqual(try client.creation(.init(),expecting:shown).commandID,1)
      XCTAssertEqual(fake.createCalls,0)
      XCTAssertTrue(fake.createAfter.calls.isEmpty)
    }
  }

  @MainActor func testCommittedAndUncommittedFailuresDoNotRetry() throws {
    for committed in [false,true] {
      let fake = FakeBrowser()
      fake.createAfter.status = UInt32(committed ? ELECTRON_NATIVE_BROWSER_MUTATION_FAILED : ELECTRON_NATIVE_BROWSER_STALE_REVISION)
      fake.createAfter.committedID = committed ? 345 : nil
      let client = try NativeBrowserClient(nativeContentView:fake.nativeView,
        api:FakeBrowser.addingCreateAfter(FakeBrowser.api))
      defer {try? client.close()}
      let request = try client.creation(.init(),after:100,expecting:client.readSnapshot())
      let result = try client.execute(request)
      XCTAssertFalse(result.succeeded)
      XCTAssertEqual(result.createdWebContentsID,committed ? 345 : nil)
      XCTAssertEqual(fake.createAfter.calls.count,1)
      let replay = try client.execute(request)
      XCTAssertTrue(replay.command.replayed)
      XCTAssertEqual(replay.createdWebContentsID,result.createdWebContentsID)
      XCTAssertEqual(fake.createAfter.mutations,committed ? 1 : 0)
      XCTAssertEqual(fake.createCalls,0)
    }
  }

  @MainActor func testForeignSnapshotsRequestsAndClosedClientsRejectBeforeDispatch() throws {
    let a = FakeBrowser(), b = FakeBrowser()
    let one = try NativeBrowserClient(nativeContentView:a.nativeView,api:FakeBrowser.addingCreateAfter(FakeBrowser.api))
    let two = try NativeBrowserClient(nativeContentView:b.nativeView,api:FakeBrowser.addingCreateAfter(FakeBrowser.api))
    defer {try? one.close();try? two.close()}
    let shown = try one.readSnapshot()
    XCTAssertThrowsError(try two.creation(.init(),after:100,expecting:shown))
    let request = try one.creation(.init(),after:100,expecting:shown)
    XCTAssertThrowsError(try two.execute(request))
    try one.close()
    XCTAssertThrowsError(try one.execute(request))
    XCTAssertThrowsError(try one.creation(.init(),after:100,expecting:shown))
    XCTAssertTrue(a.createAfter.calls.isEmpty && b.createAfter.calls.isEmpty)
  }

  @MainActor func testMalformedReceiptsAreNeverPresentedAsSuccess() throws {
    for field in 0..<3 {
      let fake = FakeBrowser()
      fake.createAfter.mutateResult = {
        if field == 0 {$0.command.status = UInt32(ELECTRON_NATIVE_BROWSER_UNKNOWN_TAB)}
        if field == 1 {$0.command.changed = 0}
        if field == 2 {$0.created_web_contents_id = -1}
      }
      let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.addingCreateAfter(FakeBrowser.api))
      defer {try? client.close()}
      let request = try client.creation(.init(),after:100,expecting:client.readSnapshot())
      XCTAssertThrowsError(try client.execute(request)) {
        XCTAssertEqual($0 as? NativeBrowserClientError,.invalidABI)
      }
      XCTAssertEqual(fake.createAfter.calls.count,1)
    }
  }

  func testStableABIAppend() {
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserCreateAfterV1>.size,64)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserCreateAfterV1>.offset(of:\.after_web_contents_id),56)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of:\.create_tab_after),296)
    XCTAssertGreaterThanOrEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.size,304)
  }
}
