import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

final class FakeGroupCreation {
  struct Received: Equatable {
    let id, model, layout: UInt64
    let ids: [Int32]
    let index: Int32
    let fields, color, collapsed: UInt32
    let title: [UInt8]
  }
  var calls: [Received] = []
  var status: UInt32 = 0, changed: UInt32 = 1, replayed: UInt32 = 0
  var reserved: UInt32 = 0, commandReserved: UInt32 = 0
  var group: Int32 = 42
  var returnedStatus: UInt32?
}

extension FakeBrowser {
  static var groupCreationAPI: ElectronNativeBrowserAPIv1 {
    var api = Self.api
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_CREATE)
    api.create_group = {host,input,output in
      let fake = FakeBrowser.from(host), control = fake.groupCreation, c = input!.pointee
      let title = c.title.map {Array(UnsafeRawBufferPointer(start:$0,count:Int(c.title_length)))} ?? []
      control.calls.append(.init(id:c.command_id,model:c.expected_model_revision,
        layout:c.expected_layout_revision,ids:Array(UnsafeBufferPointer(start:c.web_contents_ids,count:Int(c.count))),
        index:c.index,fields:c.fields,color:c.color,collapsed:c.collapsed,title:title))
      output?.pointee = .init(command:.init(status:control.status,changed:control.changed,
        replayed:control.replayed,reserved:control.commandReserved,state:fake.state),
        created_native_group_id:control.group,reserved:control.reserved)
      return control.returnedStatus ?? control.status
    }
    return api
  }
}

// ABI transport tests only; a fake must not implement Chromium grouping.
final class NativeBrowserGroupCreationTests: XCTestCase {
  @MainActor func testOwnsSourcesAndUTF8WithShownFencesAndSharedSequence() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.groupCreationAPI)
    defer {try? client.close()}
    let shown = try client.readSnapshot()
    var ids: [Int32] = [101,100]
    var properties = NativeBrowserGroupProperties(title:"Group e\u{301} 🌈",color:.orange,collapsed:true)
    let request = try client.creatingGroup(ids,properties:properties,at:7,expecting:shown)
    ids[0] = 999; properties.title = "Changed"; properties.collapsed = false
    fake.state.model_revision += 1
    let result = try client.execute(request)
    XCTAssertTrue(result.succeeded);XCTAssertEqual(result.createdNativeGroupID,42)
    let received = try XCTUnwrap(fake.groupCreation.calls.first)
    XCTAssertEqual(received.ids,[101,100]);XCTAssertEqual(received.index,7)
    XCTAssertEqual(received.model,shown.modelRevision);XCTAssertEqual(received.layout,shown.layoutRevision)
    XCTAssertEqual(received.fields,7);XCTAssertEqual(received.color,8);XCTAssertEqual(received.collapsed,1)
    XCTAssertEqual(received.title,Array("Group e\u{301} 🌈".utf8))
    XCTAssertEqual(request.commandID,1)
    XCTAssertEqual(try client.activation(of:100,expecting:shown).commandID,2)
    fake.groupCreation.replayed = 1
    XCTAssertTrue(try client.execute(request).command.replayed)
    XCTAssertEqual(fake.groupCreation.calls,[received,received])
  }

  @MainActor func testDefaultsAndExplicitEmptyFieldsRemainDistinct() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.groupCreationAPI)
    defer {try? client.close()}
    for properties in [NativeBrowserGroupProperties(),.init(title:""),.init(color:.grey),.init(collapsed:false)] {
      _ = try client.execute(client.creatingGroup([100],properties:properties,expecting:client.readSnapshot()))
    }
    XCTAssertEqual(fake.groupCreation.calls.map(\.fields),[0,1,2,4])
    XCTAssertTrue(fake.groupCreation.calls.allSatisfy {$0.index == -1 && $0.title.isEmpty && $0.color == 0 && $0.collapsed == 0})
  }

  @MainActor func testInvalidPayloadDoesNotAllocateOrDispatchAndExactBoundsPass() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.groupCreationAPI)
    defer {try? client.close()}
    let shown = try client.readSnapshot(), max = Int(ELECTRON_NATIVE_BROWSER_MAX_REORDER_TABS)
    for ids: [Int32] in [[],[0],[-1],[100,100],Array(1...Int32(max+1))] {
      XCTAssertThrowsError(try client.creatingGroup(ids,expecting:shown))
    }
    XCTAssertThrowsError(try client.creatingGroup([100],at:-1,expecting:shown))
    for title in ["A\0B",String(repeating:"🌈",count:16385)] {
      XCTAssertThrowsError(try client.creatingGroup([100],properties:.init(title:title),expecting:shown))
    }
    XCTAssertTrue(fake.groupCreation.calls.isEmpty)
    let request = try client.creatingGroup(Array(1...Int32(max)),
      properties:.init(title:String(repeating:"🌈",count:16384)),at:0,expecting:shown)
    XCTAssertEqual(request.commandID,1)
    _ = try client.execute(request)
    XCTAssertEqual(fake.groupCreation.calls.first?.ids.count,max)
    XCTAssertEqual(fake.groupCreation.calls.first?.title.count,65536)
  }

  @MainActor func testCapabilityPointerOwnerAndClosedClientFailBeforeDispatch() throws {
    for flag in [true,false] {
      let fake = FakeBrowser();var api = FakeBrowser.groupCreationAPI
      if flag {api.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_CREATE)}
      else {api.create_group = nil}
      let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:api)
      defer {try? client.close()}
      XCTAssertThrowsError(try client.creatingGroup([100],expecting:client.readSnapshot())) {
        XCTAssertEqual($0 as? NativeBrowserClientError,.missingCapability)
      }
      XCTAssertTrue(fake.groupCreation.calls.isEmpty)
    }
    let a = FakeBrowser(), b = FakeBrowser()
    let one = try NativeBrowserClient(nativeContentView:a.nativeView,api:FakeBrowser.groupCreationAPI)
    let two = try NativeBrowserClient(nativeContentView:b.nativeView,api:FakeBrowser.groupCreationAPI)
    defer {try? one.close();try? two.close()}
    let shown = try one.readSnapshot(), request = try one.creatingGroup([100],expecting:one.readSnapshot())
    XCTAssertThrowsError(try two.creatingGroup([100],expecting:shown))
    XCTAssertThrowsError(try two.execute(request))
    try one.close()
    XCTAssertThrowsError(try one.execute(request))
    XCTAssertThrowsError(try one.creatingGroup([100],expecting:shown))
    XCTAssertTrue(a.groupCreation.calls.isEmpty && b.groupCreation.calls.isEmpty)
  }

  @MainActor func testPartialMutationIdentityAndUnknownIdentityNeverCauseRetry() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.groupCreationAPI)
    defer {try? client.close()}
    let request = try client.creatingGroup([100],expecting:client.readSnapshot())
    fake.groupCreation.status = UInt32(ELECTRON_NATIVE_BROWSER_MUTATION_FAILED)
    let partial = try client.execute(request)
    XCTAssertFalse(partial.succeeded);XCTAssertTrue(partial.command.changed)
    XCTAssertEqual(partial.createdNativeGroupID,42);XCTAssertEqual(fake.groupCreation.calls.count,1)
    fake.groupCreation.group = -1
    let unknown = try client.execute(request)
    XCTAssertFalse(unknown.succeeded);XCTAssertTrue(unknown.command.changed)
    XCTAssertNil(unknown.createdNativeGroupID);XCTAssertEqual(fake.groupCreation.calls.count,2)
    fake.groupCreation.status = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION)
    fake.groupCreation.changed = 0
    XCTAssertFalse(try client.execute(request).command.changed)
    XCTAssertEqual(fake.groupCreation.calls.count,3)
  }

  @MainActor func testMalformedReceiptsFailWithoutRetry() throws {
    let fake = FakeBrowser(), c = fake.groupCreation
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.groupCreationAPI)
    defer {try? client.close()}
    let request = try client.creatingGroup([100],expecting:client.readSnapshot())
    let invalid: [() -> Void] = [
      {c.returnedStatus = UInt32(ELECTRON_NATIVE_BROWSER_MUTATION_FAILED)},
      {c.changed = 2}, {c.replayed = 2}, {c.reserved = 1}, {c.commandReserved = 1},
      {c.group = -2}, {c.group = -1}, {c.group = 0}, {c.changed = 0},
      {c.status = UInt32(ELECTRON_NATIVE_BROWSER_MUTATION_FAILED);c.changed = 0}
    ]
    for (index, mutate) in invalid.enumerated() {
      c.returnedStatus = nil;c.status = 0;c.changed = 1;c.replayed = 0
      c.reserved = 0;c.commandReserved = 0;c.group = 42
      mutate()
      XCTAssertThrowsError(try client.execute(request)) {
        XCTAssertEqual($0 as? NativeBrowserClientError,.invalidABI)
      }
      XCTAssertEqual(c.calls.count,index+1)
    }
  }

  func testAppendOnlyABI() {
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserGroupCreateV1>.size,72)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserGroupCreateResultV1>.size,56)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of:\.create_group),288)
    XCTAssertGreaterThanOrEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.size,296)
  }
}
