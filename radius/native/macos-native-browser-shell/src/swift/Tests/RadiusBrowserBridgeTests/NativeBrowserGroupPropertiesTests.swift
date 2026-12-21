import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

final class FakeGroupProperties {
  struct Received: Equatable {
    let id, model, layout: UInt64
    let group: Int32
    let fields, color, collapsed: UInt32
    let title: [UInt8]
  }
  var calls: [Received] = []
  var status: UInt32 = 0, changed: UInt32 = 1, replayed: UInt32 = 0, reserved: UInt32 = 0
  var returnedStatus: UInt32?
}
extension FakeBrowser {
  static var groupPropertiesAPI: ElectronNativeBrowserAPIv1 {
    var api = Self.api
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_PROPERTIES)
    api.update_group = {host,input,output in
      let fake = FakeBrowser.from(host), control = fake.groupProperties, c = input!.pointee
      let title = c.title.map {Array(UnsafeRawBufferPointer(start:$0,count:Int(c.title_length)))} ?? []
      control.calls.append(.init(id:c.command_id,model:c.expected_model_revision,
        layout:c.expected_layout_revision,group:c.native_group_id,fields:c.fields,color:c.color,
        collapsed:c.collapsed,title:title))
      output?.pointee = .init(status:control.status,changed:control.changed,replayed:control.replayed,
        reserved:control.reserved,state:fake.state)
      return control.returnedStatus ?? control.status
    }
    return api
  }
}

final class NativeBrowserGroupPropertiesTests: XCTestCase {
  @MainActor func testOwnedUTF8FieldsAndExactShownFences() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.groupPropertiesAPI)
    defer {try? client.close()}
    let shown = try client.readSnapshot()
    var properties = NativeBrowserGroupProperties(title:"Group e\u{301} 🌈",color:.cyan,collapsed:true)
    let request = try client.updatingGroup(12,properties:properties,expecting:shown)
    properties.title = "Different"; properties.collapsed = false
    fake.state.model_revision += 1
    XCTAssertTrue(try client.execute(request).succeeded)
    let c = try XCTUnwrap(fake.groupProperties.calls.first)
    XCTAssertEqual(c.id,1);XCTAssertEqual(c.model,shown.modelRevision)
    XCTAssertEqual(c.layout,shown.layoutRevision);XCTAssertEqual(c.group,12)
    XCTAssertEqual(c.fields,7);XCTAssertEqual(c.color,7);XCTAssertEqual(c.collapsed,1)
    XCTAssertEqual(c.title,Array("Group e\u{301} 🌈".utf8))
    XCTAssertEqual(try client.activation(of:100,expecting:shown).commandID,2)
    fake.groupProperties.replayed = 1
    XCTAssertTrue(try client.execute(request).replayed)
    XCTAssertEqual(fake.groupProperties.calls.last,c)
  }

  @MainActor func testOptionalFieldsAndExplicitEmptyTitleRemainDistinct() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.groupPropertiesAPI)
    defer {try? client.close()}
    for p in [NativeBrowserGroupProperties(title:""), .init(color:.grey), .init(collapsed:false)] {
      _ = try client.execute(client.updatingGroup(12,properties:p,expecting:client.readSnapshot()))
    }
    XCTAssertEqual(fake.groupProperties.calls.map(\.fields),[1,2,4])
    XCTAssertTrue(fake.groupProperties.calls.allSatisfy {$0.title.isEmpty && $0.color == 0 && $0.collapsed == 0})
  }

  @MainActor func testInvalidPayloadDoesNotAllocateOrDispatch() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.groupPropertiesAPI)
    defer {try? client.close()}
    let shown = try client.readSnapshot()
    for p in [NativeBrowserGroupProperties(),.init(title:"A\0B"),
              .init(title:String(repeating:"x",count:Int(ELECTRON_NATIVE_BROWSER_MAX_GROUP_TITLE_BYTES)+1))] {
      XCTAssertThrowsError(try client.updatingGroup(12,properties:p,expecting:shown))
    }
    for group:Int32 in [0,-1] {
      XCTAssertThrowsError(try client.updatingGroup(group,properties:.init(title:"A"),expecting:shown))
    }
    XCTAssertTrue(fake.groupProperties.calls.isEmpty)
    let max = try client.updatingGroup(12,properties:.init(title:String(repeating:"x",
      count:Int(ELECTRON_NATIVE_BROWSER_MAX_GROUP_TITLE_BYTES))),expecting:shown)
    XCTAssertEqual(max.commandID,1)
  }

  @MainActor func testCapabilityAndPointerAreRequired() throws {
    for flag in [true,false] {
      let fake = FakeBrowser();var api = FakeBrowser.groupPropertiesAPI
      if flag {api.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_PROPERTIES)}
      else {api.update_group = nil}
      let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:api)
      defer {try? client.close()}
      XCTAssertThrowsError(try client.updatingGroup(12,properties:.init(title:"A"),expecting:client.readSnapshot())) {
        XCTAssertEqual($0 as? NativeBrowserClientError,.missingCapability)
      }
      XCTAssertTrue(fake.groupProperties.calls.isEmpty)
    }
  }

  @MainActor func testWrongAndClosedOwnersCannotUpdateGroup() throws {
    let a = FakeBrowser(), b = FakeBrowser()
    let one = try NativeBrowserClient(nativeContentView:a.nativeView,api:FakeBrowser.groupPropertiesAPI)
    let two = try NativeBrowserClient(nativeContentView:b.nativeView,api:FakeBrowser.groupPropertiesAPI)
    defer {try? one.close();try? two.close()}
    let shown = try one.readSnapshot(), request = try one.updatingGroup(12,properties:.init(title:"A"),expecting:one.readSnapshot())
    XCTAssertThrowsError(try two.updatingGroup(12,properties:.init(title:"A"),expecting:shown))
    XCTAssertThrowsError(try two.execute(request))
    try one.close();XCTAssertThrowsError(try one.execute(request))
    XCTAssertTrue(a.groupProperties.calls.isEmpty && b.groupProperties.calls.isEmpty)
  }

  @MainActor func testFailureAndMalformedReceiptsNeverCauseRetry() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.groupPropertiesAPI)
    defer {try? client.close()}
    let request = try client.updatingGroup(12,properties:.init(title:"A"),expecting:client.readSnapshot())
    fake.groupProperties.status = UInt32(ELECTRON_NATIVE_BROWSER_MUTATION_FAILED)
    let failure = try client.execute(request)
    XCTAssertFalse(failure.succeeded);XCTAssertTrue(failure.changed);XCTAssertEqual(fake.groupProperties.calls.count,1)
    fake.groupProperties.status = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION);fake.groupProperties.changed = 0
    XCTAssertFalse(try client.execute(request).succeeded);XCTAssertEqual(fake.groupProperties.calls.count,2)
    fake.groupProperties.returnedStatus = 0;XCTAssertThrowsError(try client.execute(request))
    fake.groupProperties.returnedStatus = nil;fake.groupProperties.changed = 2;XCTAssertThrowsError(try client.execute(request))
    fake.groupProperties.changed = 0;fake.groupProperties.reserved = 1;XCTAssertThrowsError(try client.execute(request))
  }

  func testAppendOnlyABI() {
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserGroupPropertiesV1>.size,56)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of:\.update_group),280)
    XCTAssertGreaterThanOrEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.size,288)
    XCTAssertEqual(NativeBrowserGroupColor.allCases.map(\.rawValue),Array(0...8))
  }
}
