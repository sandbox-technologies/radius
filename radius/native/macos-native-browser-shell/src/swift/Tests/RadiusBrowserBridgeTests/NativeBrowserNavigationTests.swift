import CElectronNativeBrowser
import Foundation
import XCTest
@testable import ElectronBrowser

// ABI doubles only. They do not certify Chromium navigation event ordering.
final class FakeNavigationControls {
  var status = UInt32(ELECTRON_NATIVE_BROWSER_OK)
  var copies = 0
  var releases = 0
  var returnNullSnapshot = false
  var mutate: ((FakeNavigation) -> Void)?
  var onRelease: (() -> Void)?
}

final class FakeNavigation {
  let view = UnsafeMutablePointer<ElectronNativeBrowserNavigationViewV1>.allocate(capacity: 1)
  let entries = UnsafeMutablePointer<ElectronNativeBrowserNavigationEntryV1>.allocate(capacity: 2)
  let bytes: UnsafeMutablePointer<UInt8>
  let byteCount: Int
  var returnNullView = false
  var onRelease: (() -> Void)?

  init(state: ElectronNativeBrowserStateV1, id: Int32 = 100) {
    var utf8 = [UInt8]()
    func text(_ value: String) -> ElectronNativeBrowserTextV1 {
      let span = ElectronNativeBrowserTextV1(offset: UInt64(utf8.count), length: UInt64(value.utf8.count))
      utf8.append(contentsOf: value.utf8)
      return span
    }
    let firstURL = text("https://example.test/one")
    let secondURL = text("https://example.test/two")
    var first = ElectronNativeBrowserNavigationEntryV1()
    first.entry_id = 51; first.index = 0; first.http_status_code = 200
    first.title = text("First"); first.url = firstURL; first.virtual_url = firstURL
    first.original_url = firstURL
    var second = ElectronNativeBrowserNavigationEntryV1()
    second.entry_id = 73; second.index = 1; second.http_status_code = 201
    second.flags = UInt32(ELECTRON_NATIVE_NAV_ENTRY_HAS_POST_DATA)
    second.transition = 0xf1234567
    second.title = text("Résumé 🦊\0tail"); second.url = secondURL
    second.virtual_url = text("view-source:https://example.test/two")
    second.original_url = text("https://example.test/redirect")
    second.favicon_url = text("https://example.test/icon.png")
    entries.initialize(to: first)
    entries.advanced(by: 1).initialize(to: second)
    var metadata = ElectronNativeBrowserNavigationViewV1()
    metadata.state = state
    metadata.navigation_revision = 9_007_199_254_740_999
    metadata.presentation_revision = 90
    metadata.window_presentation_revision = 300
    metadata.web_contents_id = id
    metadata.entry_count = 2
    metadata.current_index = 0; metadata.committed_index = 1
    metadata.pending_index = 0; metadata.pending_entry_id = 51
    metadata.flags = UInt32(ELECTRON_NATIVE_NAV_LOADING | ELECTRON_NATIVE_NAV_BACK_BUTTON_ENABLED)
    metadata.document = ElectronNativeBrowserTokenV1(high: 0xfedcba9876543210, low: 0x123456789abcdef0)
    metadata.committed_url = secondURL; metadata.visible_url = firstURL; metadata.pending_url = firstURL
    byteCount = utf8.count
    bytes = .allocate(capacity: byteCount)
    bytes.initialize(from: utf8, count: byteCount)
    metadata.utf8_length = UInt64(byteCount)
    metadata.utf8 = UnsafePointer(bytes)
    metadata.entries = UnsafePointer(entries)
    view.initialize(to: metadata)
  }
  deinit {
    view.deinitialize(count: 1); view.deallocate()
    entries.deinitialize(count: 2); entries.deallocate()
    bytes.deinitialize(count: byteCount); bytes.deallocate()
    onRelease?()
  }
}

extension FakeBrowser {
  static var navigationAPI: ElectronNativeBrowserAPIv1 {
    var api = Self.api
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_NAVIGATION_STATE)
    api.copy_navigation = { host, id, output in
      let fake = FakeBrowser.from(host)
      output?.pointee = nil
      guard fake.navigation.status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { return fake.navigation.status }
      fake.navigation.copies += 1
      if fake.navigation.returnNullSnapshot { return UInt32(ELECTRON_NATIVE_BROWSER_OK) }
      let captured = FakeNavigation(state: fake.state, id: id)
      fake.navigation.mutate?(captured)
      captured.onRelease = {
        fake.navigation.releases += 1
        fake.navigation.onRelease?()
      }
      output?.pointee = OpaquePointer(Unmanaged.passRetained(captured).toOpaque())
      return UInt32(ELECTRON_NATIVE_BROWSER_OK)
    }
    api.navigation_view = { handle in
      let captured = Unmanaged<FakeNavigation>.fromOpaque(UnsafeRawPointer(handle!)).takeUnretainedValue()
      return captured.returnNullView ? nil : UnsafePointer(captured.view)
    }
    api.release_navigation = { handle in
      Unmanaged<FakeNavigation>.fromOpaque(UnsafeRawPointer(handle!)).release()
    }
    return api
  }
}

final class NativeBrowserNavigationTests: XCTestCase {
  private func state() -> ElectronNativeBrowserStateV1 {
    .init(model_revision: 17, layout_revision: 22, window_session_id: 9,
          active_web_contents_id: 100, tab_count: 2, reserved: 0)
  }

  func testOwnedCopyKeepsExactDocumentIdentityHistoryAndPendingState() async throws {
    let wire: NativeBrowserNavigationWire = try {
      let source = FakeNavigation(state: state())
      let copied = try NativeBrowserNavigationWire(view: source.view.pointee, owner: UUID(), requestedID: 100)
      source.bytes.pointee = 0xff
      source.entries.pointee.entry_id = 999
      return copied
    }()
    let value = try await Task.detached {
      XCTAssertFalse(Thread.isMainThread)
      return try wire.decode()
    }.value
    XCTAssertEqual(value.navigationRevision, 9_007_199_254_740_999)
    XCTAssertEqual(value.presentationRevision, 90)
    XCTAssertEqual(value.snapshot.presentationRevision, 300)
    XCTAssertEqual(value.document?.high, 0xfedcba9876543210)
    XCTAssertEqual(value.document?.low, 0x123456789abcdef0)
    XCTAssertEqual(value.entries.map(\.id), [51, 73])
    XCTAssertEqual(value.entries.map(\.index), [0, 1])
    XCTAssertEqual(value.entries[1].title, "Résumé 🦊\0tail")
    XCTAssertEqual(value.entries[1].transition, 0xf1234567)
    XCTAssertTrue(value.entries[1].flags.contains(.hasPostData))
    XCTAssertEqual(value.entries[1].virtualURL, "view-source:https://example.test/two")
    XCTAssertEqual(value.entries[1].originalURL, "https://example.test/redirect")
    XCTAssertEqual(value.pendingEntryID, 51)
    XCTAssertEqual(value.pendingIndex, 0)
    XCTAssertEqual(value.currentIndex, 0)
    XCTAssertEqual(value.committedIndex, 1)
    XCTAssertEqual(value.committedURL, "https://example.test/two")
    XCTAssertEqual(value.visibleURL, "https://example.test/one")
    XCTAssertEqual(value.pendingURL, value.visibleURL)
    XCTAssertTrue(value.flags.contains(.backButtonEnabled))
    XCTAssertFalse(value.flags.contains(.canGoBack)) // Never collapse the two rules.
  }

  func testMalformedStateFailsWithoutReindexingOrRepair() throws {
    let mutations: [(FakeNavigation) -> Void] = [
      { $0.view.pointee.web_contents_id = 101 },
      { $0.view.pointee.navigation_revision = 0 },
      { $0.view.pointee.presentation_revision = 0 },
      { $0.view.pointee.window_presentation_revision = 0 },
      { $0.view.pointee.state.model_revision = 0 },
      { $0.view.pointee.state.reserved = 1 },
      { $0.view.pointee.entry_count = UInt64.max },
      { $0.view.pointee.utf8_length = UInt64.max },
      { $0.view.pointee.entries = nil },
      { $0.view.pointee.utf8 = nil },
      { $0.view.pointee.current_index = 2 },
      { $0.view.pointee.current_index = 1 },
      { $0.view.pointee.committed_index = -2 },
      { $0.view.pointee.pending_index = 2 },
      { $0.view.pointee.pending_entry_id = -2 },
      { $0.view.pointee.pending_entry_id = 73 },
      { $0.view.pointee.pending_entry_id = -1; $0.view.pointee.pending_index = -1 },
      { $0.view.pointee.flags = 1 << 31 },
      { $0.entries.pointee.index = 1 },
      { $0.entries.advanced(by: 1).pointee.entry_id = 51 },
      { $0.entries.pointee.entry_id = -1 },
      { $0.entries.pointee.reserved = 1 },
      { $0.entries.pointee.http_status_code = -1 },
      { $0.entries.pointee.flags = 1 << 31 },
      { $0.entries.pointee.title.offset = UInt64.max },
      { $0.entries.pointee.title.length = UInt64.max },
      { $0.view.pointee.visible_url.length = UInt64.max },
      { $0.bytes.pointee = 0xff }
    ]
    for mutate in mutations {
      let source = FakeNavigation(state: state())
      mutate(source)
      XCTAssertThrowsError(try NativeBrowserNavigationWire(view: source.view.pointee, owner: UUID(),
                                                          requestedID: 100).decode()) {
        XCTAssertEqual($0 as? NativeBrowserClientError, .invalidABI)
      }
    }
  }

  func testEmptyInitialAndNewPendingEntryAreRepresentedWithoutSyntheticHistory() throws {
    let source = FakeNavigation(state: state())
    source.view.pointee.entry_count = 0
    source.view.pointee.entries = nil
    source.view.pointee.current_index = -1; source.view.pointee.committed_index = -1
    source.view.pointee.pending_index = -1
    source.view.pointee.pending_entry_id = 91 // A new navigation isn't in history.
    source.view.pointee.document = .init()
    source.view.pointee.flags = UInt32(ELECTRON_NATIVE_NAV_INITIAL)
    let pending = try NativeBrowserNavigationWire(view: source.view.pointee, owner: UUID(), requestedID: 100).decode()
    XCTAssertTrue(pending.entries.isEmpty)
    XCTAssertNil(pending.currentIndex)
    XCTAssertNil(pending.document)
    XCTAssertNil(pending.pendingIndex)
    XCTAssertEqual(pending.pendingEntryID, 91)
    source.view.pointee.pending_entry_id = -1
    source.view.pointee.pending_url = .init()
    let idle = try NativeBrowserNavigationWire(view: source.view.pointee, owner: UUID(), requestedID: 100).decode()
    XCTAssertNil(idle.pendingEntryID)
    XCTAssertEqual(idle.pendingURL, "")
  }

  func testCancelledWorkerNeverReturnsPartialHistory() async throws {
    let source = FakeNavigation(state: state())
    let wire = try NativeBrowserNavigationWire(view: source.view.pointee, owner: UUID(), requestedID: 100)
    let task = Task.detached {
      withUnsafeCurrentTask { $0?.cancel() }
      return try wire.decode()
    }
    do { _ = try await task.value; XCTFail("cancelled decode succeeded") }
    catch { XCTAssertTrue(error is CancellationError) }
  }

  @MainActor
  func testClientReleasesNativeCaptureBeforeDecodeAndDoesNotConsumeCommandIDs() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationAPI)
    defer { try? client.close() }
    fake.navigation.onRelease = { fake.presentationRevision = 301 }
    let value = try await client.readNavigation(for: 100)
    XCTAssertEqual(fake.navigation.copies, 1)
    XCTAssertEqual(fake.navigation.releases, 1)
    XCTAssertEqual(value.snapshot.presentationRevision, 300) // Never relabel an old snapshot.
    XCTAssertEqual(fake.presentationRevision, 301)
    let request = try client.activation(of: 100, expecting: value.snapshot)
    XCTAssertEqual(request.commandID, 1)
    let other = FakeBrowser()
    let otherClient = try NativeBrowserClient(nativeContentView: other.nativeView, api: FakeBrowser.navigationAPI)
    defer { try? otherClient.close() }
    XCTAssertThrowsError(try otherClient.activation(of: 100, expecting: value.snapshot)) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .wrongClient)
    }
  }

  @MainActor
  func testMissingCapabilitiesAndBadPointersFailWithoutFallback() async throws {
    for mutate: (inout ElectronNativeBrowserAPIv1) -> Void in [
      { $0.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_NAVIGATION_STATE) },
      { $0.copy_navigation = nil }, { $0.navigation_view = nil }, { $0.release_navigation = nil }
    ] {
      let fake = FakeBrowser()
      var api = FakeBrowser.navigationAPI
      mutate(&api)
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
      do { _ = try await client.readNavigation(for: 100); XCTFail("missing capability succeeded") }
      catch { XCTAssertEqual(error as? NativeBrowserClientError, .missingCapability) }
      XCTAssertEqual(fake.navigation.copies, 0)
      try client.close()
    }
    for nullView in [false, true] {
      let fake = FakeBrowser()
      fake.navigation.returnNullSnapshot = !nullView
      fake.navigation.mutate = { $0.returnNullView = nullView }
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationAPI)
      do { _ = try await client.readNavigation(for: 100); XCTFail("invalid pointer succeeded") }
      catch { XCTAssertEqual(error as? NativeBrowserClientError, .invalidABI) }
      XCTAssertEqual(fake.navigation.releases, nullView ? 1 : 0)
      try client.close()
    }
  }

  @MainActor
  func testStatusLimitsMalformedReadbackAndClosedClients() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationAPI)
    for status in [ELECTRON_NATIVE_BROWSER_LIMIT_EXCEEDED, ELECTRON_NATIVE_BROWSER_UNKNOWN_TAB,
                   ELECTRON_NATIVE_BROWSER_WRONG_WINDOW, ELECTRON_NATIVE_BROWSER_STALE_REVISION,
                   ELECTRON_NATIVE_BROWSER_BUSY, ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED] {
      fake.navigation.status = UInt32(status)
      do { _ = try await client.readNavigation(for: 100); XCTFail("failure was converted to success") }
      catch { XCTAssertEqual((error as? NativeBrowserFailure)?.code, UInt32(status)) }
    }
    XCTAssertEqual(fake.navigation.copies, 0)
    fake.navigation.status = UInt32(ELECTRON_NATIVE_BROWSER_OK)
    fake.navigation.mutate = { $0.view.pointee.committed_index = 99 }
    do { _ = try await client.readNavigation(for: 100); XCTFail("malformed history succeeded") }
    catch { XCTAssertEqual(error as? NativeBrowserClientError, .invalidABI) }
    XCTAssertEqual(fake.navigation.releases, 1)
    do { _ = try await client.readNavigation(for: 0); XCTFail("invalid id succeeded") }
    catch { XCTAssertEqual((error as? NativeBrowserFailure)?.code, UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT)) }
    try client.close()
    do { _ = try await client.readNavigation(for: 100); XCTFail("closed client succeeded") }
    catch { XCTAssertEqual(error as? NativeBrowserClientError, .closed) }
  }

  @MainActor
  func testClosureDuringDecodeRejectsDetachedResultAfterReleasingSnapshot() async throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.navigationAPI)
    fake.navigation.onRelease = { MainActor.assumeIsolated { try? client.close() } }
    do { _ = try await client.readNavigation(for: 100); XCTFail("closed client returned history") }
    catch { XCTAssertEqual(error as? NativeBrowserClientError, .closed) }
    XCTAssertEqual(fake.navigation.releases, 1)
    XCTAssertEqual(fake.closed, 1)
  }
}
