import CElectronNativeBrowser
import Foundation
import XCTest
@testable import ElectronBrowser
@testable import RadiusNativeTabs

final class NativeBrowserNewTabDestinationTests: XCTestCase {
  @MainActor private func client(_ fake: FakeBrowser, collapsed: Bool = false) throws -> NativeBrowserClient {
    fake.state.tab_count = 2
    fake.mutateCatalog = { [unowned fake] catalog in
      catalog.view.pointee.state = fake.state
      catalog.groups.pointee.collapsed = collapsed ? 1 : 0
    }
    return try .init(nativeContentView:fake.nativeView,
      api:FakeBrowser.addingCreateAfter(FakeBrowser.addingLayout(FakeBrowser.navigationCommandAPI)))
  }

  @MainActor func testOrdinaryCommandDoesNotInheritSelectedSplitGroupOrOpener() async throws {
    let fake = FakeBrowser(), client = try client(fake,collapsed:true)
    defer {try? client.close()}
    let shown = try await client.readWindowObservation()
    XCTAssertTrue(shown.catalog.tabs.allSatisfy {$0.group != nil && $0.split != nil})
    let destination = try RadiusNativeNewTabDestination.resolve(groupKey:nil,shown:shown,groupIDs:[:])
    XCTAssertEqual(destination,.ungrouped)
    _ = try client.execute(client.creation(destination.creationOptions(content:.init(url:"about:blank",muted:true)),
      expecting:shown.snapshot))
    XCTAssertEqual(fake.receivedCreation?.group,-1)
    XCTAssertEqual(fake.receivedCreation?.opener,-1)
    XCTAssertEqual(fake.receivedCreation?.index,-1)
    XCTAssertEqual(fake.receivedCreation?.flags,UInt32(ELECTRON_NATIVE_CREATE_ACTIVE|ELECTRON_NATIVE_CREATE_MUTED))
  }

  @MainActor func testExpandedAndCollapsedGroupsCarryExactProductContextAndNativeDefaults() async throws {
    for collapsed in [false,true] {
      let fake = FakeBrowser(), client = try client(fake,collapsed:collapsed)
      defer {try? client.close()}
      let shown = try await client.readWindowObservation()
      let group = try XCTUnwrap(shown.catalog.groups.first)
      let destination = try RadiusNativeNewTabDestination.resolve(groupKey:"project:工作",
        shown:shown,groupIDs:[group.id:"project:工作"])
      XCTAssertEqual(destination,.group(key:"project:工作",native:group))
      if case .group(_,let native) = destination {XCTAssertEqual(native.collapsed,collapsed)}
      fake.state.model_revision += 1
      let request = try client.creation(destination.creationOptions(content:.init(url:"about:blank#scoped")),
        expecting:shown.snapshot)
      _ = try client.execute(request)
      XCTAssertEqual(fake.receivedCreation?.group,42)
      XCTAssertEqual(fake.receivedCreation?.index,-1)
      XCTAssertEqual(fake.receivedCreation?.opener,-1)
      XCTAssertEqual(fake.receivedCreation?.model,shown.snapshot.modelRevision)
      XCTAssertEqual(fake.receivedCreation?.layout,shown.snapshot.layoutRevision)
      XCTAssertEqual(fake.receivedCreation?.flags,UInt32(ELECTRON_NATIVE_CREATE_ACTIVE))
      XCTAssertEqual(shown.catalog.groups.first?.collapsed,collapsed)
      XCTAssertEqual(shown.catalog.tabs.map(\.webContentsID),[100,101])
    }
  }

  @MainActor func testRightSourcePreservesShownContextWithoutInheritingGroupSplitOrOpener() async throws {
    for collapsed in [false,true] {
      let fake = FakeBrowser(), client = try client(fake,collapsed:collapsed)
      defer {try? client.close()}
      let shown = try await client.readWindowObservation()
      let source = try XCTUnwrap(shown.catalog.tabs.first)
      let destination = try RadiusNativeNewTabDestination.resolve(after:source.webContentsID,shown:shown)
      XCTAssertEqual(destination,.after(native:source))
      let options = try destination.creationOptions(content:.init(url:"about:blank#right",muted:true))
      fake.state.model_revision += 1
      let request = try client.creation(options,after:source.webContentsID,expecting:shown.snapshot)
      _ = try client.execute(request)
      let received = try XCTUnwrap(fake.createAfter.calls.first)
      XCTAssertEqual(received.anchor,100)
      XCTAssertEqual(received.create.model,shown.snapshot.modelRevision)
      XCTAssertEqual(received.create.layout,shown.snapshot.layoutRevision)
      XCTAssertEqual(received.create.group,-1)
      XCTAssertEqual(received.create.opener,-1)
      XCTAssertEqual(received.create.index,-1)
      XCTAssertEqual(received.create.flags,UInt32(ELECTRON_NATIVE_CREATE_ACTIVE|ELECTRON_NATIVE_CREATE_MUTED))
      XCTAssertEqual(fake.createCalls,0)
      XCTAssertEqual(shown.catalog.groups.first?.collapsed,collapsed)
      XCTAssertEqual(shown.catalog.tabs.map(\.webContentsID),[100,101])
    }
  }

  @MainActor func testRightSourceMustBeUniqueInTheOpeningObservation() async throws {
    let fake = FakeBrowser(), client = try client(fake)
    defer {try? client.close()}
    let shown = try await client.readWindowObservation()
    for id: Int32 in [-1,0,999] {
      XCTAssertThrowsError(try RadiusNativeNewTabDestination.resolve(after:id,shown:shown))
    }
    XCTAssertTrue(fake.createAfter.calls.isEmpty)
    XCTAssertEqual(try client.creation(.init(),after:100,expecting:shown.snapshot).commandID,1)
  }

  @MainActor func testCanonicalTokenKeyAndUnknownStaleOrAmbiguousProductKeys() async throws {
    let fake = FakeBrowser(), client = try client(fake)
    defer {try? client.close()}
    let shown = try await client.readWindowObservation()
    let group = try XCTUnwrap(shown.catalog.groups.first)
    let key = "native-group:\(group.id.high):\(group.id.low)"
    XCTAssertEqual(try RadiusNativeNewTabDestination.resolve(groupKey:key,shown:shown,groupIDs:[:]),
      .group(key:key,native:group))
    for invalid in ["42","native-group:0:42","missing",key+" "] {
      XCTAssertThrowsError(try RadiusNativeNewTabDestination.resolve(groupKey:invalid,shown:shown,groupIDs:[:]))
    }
    XCTAssertThrowsError(try RadiusNativeNewTabDestination.resolve(groupKey:key,
      shown:shown,groupIDs:[group.id:"renamed-product-key"]))
    let second = NativeBrowserGroup(id:.init(.init(high:1,low:2)),nativeGroupID:43,
      collapsed:false,color:0,title:"Other")
    let ambiguous = try NativeBrowserWindowObservation(catalog:.init(snapshot:shown.snapshot,
      tabs:shown.catalog.tabs,groups:[group,second]),activeNavigation:shown.activeNavigation,layout:shown.layout)
    XCTAssertThrowsError(try RadiusNativeNewTabDestination.resolve(groupKey:"same",shown:ambiguous,
      groupIDs:[group.id:"same",second.id:"same"]))
    XCTAssertEqual(fake.createCalls,0)
  }

  @MainActor func testMissingLiveNativeGroupFailsAndContentErrorsNeverMutate() async throws {
    let fake = FakeBrowser(), client = try client(fake)
    defer {try? client.close()}
    let shown = try await client.readWindowObservation()
    let group = try XCTUnwrap(shown.catalog.groups.first)
    let missing = NativeBrowserGroup(id:group.id,nativeGroupID:nil,collapsed:false,color:0,title:"Missing")
    XCTAssertThrowsError(try RadiusNativeNewTabDestination.group(key:"missing",native:missing)
      .creationOptions(content:.init()))
    let empty = try NativeBrowserWindowObservation(catalog:.init(snapshot:shown.snapshot,
      tabs:shown.catalog.tabs.map { .init(webContentsID:$0.webContentsID,flags:$0.flags,
        group:nil,split:$0.split,title:$0.title,url:$0.url) },groups:[group]),
      activeNavigation:shown.activeNavigation,layout:shown.layout)
    XCTAssertThrowsError(try RadiusNativeNewTabDestination.resolve(groupKey:"empty",shown:empty,groupIDs:[group.id:"empty"]))
    for url in ["","about:blank\0bad"] {
      XCTAssertThrowsError(try client.creation(RadiusNativeNewTabDestination.ungrouped
        .creationOptions(content:.init(url:url)),expecting:shown.snapshot))
    }
    XCTAssertEqual(fake.createCalls,0)
    XCTAssertEqual(try client.creation(.init(),expecting:shown.snapshot).commandID,1)
  }
}
