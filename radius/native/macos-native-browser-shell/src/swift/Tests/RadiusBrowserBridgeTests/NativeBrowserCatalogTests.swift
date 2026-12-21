import CElectronNativeBrowser
import Foundation
import XCTest
@testable import ElectronBrowser

// Owns a test ABI allocation, just as the fork catalog owns its immutable data.
final class FakeCatalog {
  let view = UnsafeMutablePointer<ElectronNativeBrowserCatalogViewV1>.allocate(capacity: 1)
  let tabs = UnsafeMutablePointer<ElectronNativeBrowserTabV1>.allocate(capacity: 2)
  let groups = UnsafeMutablePointer<ElectronNativeBrowserGroupV1>.allocate(capacity: 1)
  let bytes: UnsafeMutablePointer<UInt8>
  let byteCount: Int
  var onRelease: (() -> Void)?

  init(state: ElectronNativeBrowserStateV1) {
    var utf8 = [UInt8]()
    func text(_ string: String) -> ElectronNativeBrowserTextV1 {
      let span = ElectronNativeBrowserTextV1(offset: UInt64(utf8.count), length: UInt64(string.utf8.count))
      utf8.append(contentsOf: string.utf8)
      return span
    }
    let title = text("Résumé 🦊\0tail")
    let url = text("https://example.test/one")
    let secondTitle = text("Second")
    let secondURL = text("https://example.test/two")
    let groupTitle = text("工作")
    let token = ElectronNativeBrowserTokenV1(high: 0xfedcba9876543210, low: 0x123456789abcdef0)
    let split = ElectronNativeBrowserTokenV1(high: 0x0123456789abcdef, low: 0xfedcba9876543210)
    tabs.initialize(to: ElectronNativeBrowserTabV1(web_contents_id: 100,
      flags: UInt32(ELECTRON_NATIVE_TAB_ACTIVE | ELECTRON_NATIVE_TAB_SELECTED),
      group: token, split: split, title: title, url: url))
    tabs.advanced(by: 1).initialize(to: ElectronNativeBrowserTabV1(web_contents_id: 101,
      flags: UInt32(ELECTRON_NATIVE_TAB_SELECTED | ELECTRON_NATIVE_TAB_MUTED | ELECTRON_NATIVE_TAB_LOADING),
      group: token, split: split, title: secondTitle, url: secondURL))
    groups.initialize(to: ElectronNativeBrowserGroupV1(id: token, native_group_id: 42,
      collapsed: 0, color: 4, reserved: 0, title: groupTitle))
    byteCount = utf8.count
    bytes = .allocate(capacity: byteCount)
    bytes.initialize(from: utf8, count: byteCount)
    var state = state
    state.tab_count = 2
    state.active_web_contents_id = 100
    view.initialize(to: ElectronNativeBrowserCatalogViewV1(state: state, presentation_revision: 300,
      tab_count: 2, group_count: 1, utf8_length: UInt64(byteCount), tabs: tabs, groups: groups, utf8: bytes))
  }
  deinit {
    view.deinitialize(count: 1); view.deallocate()
    tabs.deinitialize(count: 2); tabs.deallocate()
    groups.deinitialize(count: 1); groups.deallocate()
    bytes.deinitialize(count: byteCount); bytes.deallocate()
    onRelease?()
  }
}

final class NativeBrowserCatalogTests: XCTestCase {
  func testValueCopySurvivesNativeReleaseAndDecodesOffMainThread() async throws {
    let owner = UUID()
    let wire: NativeBrowserCatalogWire = try {
      let fixture = FakeCatalog(state: ElectronNativeBrowserStateV1())
      let wire = try NativeBrowserCatalogWire(view: fixture.view.pointee, owner: owner)
      fixture.tabs.pointee.web_contents_id = 999
      fixture.bytes.pointee = 0xff
      return wire
    }()
    let catalog = try await Task.detached {
      XCTAssertFalse(Thread.isMainThread)
      return try wire.decode()
    }.value
    XCTAssertEqual(catalog.tabs.map(\.webContentsID), [100, 101])
    XCTAssertEqual(catalog.tabs[0].title, "Résumé 🦊\0tail")
    XCTAssertEqual(catalog.tabs[0].group?.high, 0xfedcba9876543210)
    XCTAssertEqual(catalog.tabs[0].split, catalog.tabs[1].split)
    XCTAssertEqual(catalog.tabs.filter { $0.flags.contains(.selected) }.count, 2)
    XCTAssertEqual(catalog.tabs.filter { $0.flags.contains(.active) }.count, 1)
    XCTAssertTrue(catalog.tabs[1].flags.contains([.muted, .loading]))
    XCTAssertEqual(catalog.groups.first?.title, "工作")
    XCTAssertEqual(catalog.groups.first?.nativeGroupID, 42)
    XCTAssertEqual(catalog.snapshot.presentationRevision, 300)
  }

  func testMalformedCatalogsFailInsteadOfRepairingBrowserState() throws {
    let mutations: [(FakeCatalog) -> Void] = [
      { $0.view.pointee.tabs = nil },
      { $0.view.pointee.utf8 = nil },
      { $0.view.pointee.tab_count = UInt64.max },
      { $0.view.pointee.group_count = 3 },
      { $0.view.pointee.utf8_length = UInt64.max },
      { $0.tabs.pointee.title.offset = UInt64.max },
      { $0.tabs.pointee.title.length = UInt64.max },
      { $0.bytes.pointee = 0xff },
      { $0.tabs.advanced(by: 1).pointee.web_contents_id = 100 },
      { $0.tabs.pointee.group.low = 1 },
      { $0.view.pointee.state.active_web_contents_id = 999 },
      { $0.tabs.advanced(by: 1).pointee.flags |= UInt32(ELECTRON_NATIVE_TAB_ACTIVE) },
      { $0.groups.pointee.color = 99 },
      { $0.groups.pointee.collapsed = 2 },
      { $0.groups.pointee.native_group_id = -2 },
      { $0.groups.pointee.reserved = 1 }
    ]
    for mutate in mutations {
      let fixture = FakeCatalog(state: ElectronNativeBrowserStateV1())
      mutate(fixture)
      XCTAssertThrowsError(try NativeBrowserCatalogWire(view: fixture.view.pointee, owner: UUID()).decode()) {
        XCTAssertEqual($0 as? NativeBrowserClientError, .invalidABI)
      }
    }
  }

  func testEmptyWindowAndUnknownFutureTabFlagsArePreserved() throws {
    var empty = ElectronNativeBrowserCatalogViewV1()
    empty.state.active_web_contents_id = -1
    let catalog = try NativeBrowserCatalogWire(view: empty, owner: UUID()).decode()
    XCTAssertTrue(catalog.tabs.isEmpty)
    let fixture = FakeCatalog(state: ElectronNativeBrowserStateV1())
    fixture.tabs.pointee.flags |= 1 << 31
    let extended = try NativeBrowserCatalogWire(view: fixture.view.pointee, owner: UUID()).decode()
    XCTAssertNotEqual(extended.tabs[0].flags.rawValue & (1 << 31), 0)
  }

  func testCancelledDecodeDoesNotDeliverPartialCatalog() async throws {
    let fixture = FakeCatalog(state: ElectronNativeBrowserStateV1())
    let wire = try NativeBrowserCatalogWire(view: fixture.view.pointee, owner: UUID())
    let task = Task {
      withUnsafeCurrentTask { $0?.cancel() }
      return try wire.decode()
    }
    do {
      _ = try await task.value
      XCTFail("Cancelled worker returned a catalog")
    } catch { XCTAssertTrue(error is CancellationError) }
  }

  @MainActor
  func testClientReleasesCaptureBeforeAsyncDecodeAndHandlesCopyErrors() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
    defer { try? client.close() }
    let catalog = try await client.readCatalog()
    XCTAssertEqual(fake.catalogCopies, 1)
    XCTAssertEqual(fake.catalogReleases, 1)
    XCTAssertEqual(catalog.tabs.map(\.webContentsID), [100, 101])
    fake.catalogStatus = UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED)
    do {
      _ = try await client.readCatalog()
      XCTFail("Expected closed-window failure")
    } catch { XCTAssertEqual((error as? NativeBrowserFailure)?.code, UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED)) }
    XCTAssertEqual(fake.catalogReleases, 1)
  }

  func testMetadataInvalidationDoesNotPretendModelRevisionChanged() async throws {
    try await MainActor.run {
      let fake = FakeBrowser()
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
      defer { try? client.close() }
      var observations = [NativeBrowserSnapshot]()
      client.onObservation = { if let snapshot = try? $0.get() { observations.append(snapshot) } }
      fake.notify()
      fake.presentationRevision += 1
      fake.notify()
      XCTAssertEqual(observations.count, 2)
      XCTAssertEqual(observations[0].modelRevision, observations[1].modelRevision)
      XCTAssertNotEqual(observations[0].presentationRevision, observations[1].presentationRevision)
      XCTAssertNotEqual(observations[0], observations[1])
    }
  }
}
