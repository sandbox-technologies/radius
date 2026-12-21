import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

final class FakeSessionCapture {
  var copies = 0
  var status: UInt32 = 0
  var flags: UInt32 = 0, warnings: UInt32 = 0, encodingStatus: UInt32 = 0
  var revision: UInt64 = 300
  var ids: [Int32] = [100,101]
  var session: NativeBrowserRestorationSession = {
    var value = NativeBrowserRestorationSession(tabs: [
      .init(id: .init("tab-0"), url: "about:blank#capture-one"),
      .init(id: .init("tab-1"), url: "about:blank#capture-two")])
    value.activeTabId = .init("tab-0")
    value.tabs[0].metadataJSON = #"{"é":1,"e\u0301":2,"nested":null}"#
    return value
  }()
  var bytes: Data?
  var produceValue = true
  var mutate: ((inout ElectronNativeBrowserSessionViewV1) -> Void)?
  var onRead: (() -> Void)?
  var onRelease: (() -> Void)?
}
private final class FakeCapturedValue {
  let view = UnsafeMutablePointer<ElectronNativeBrowserSessionViewV1>.allocate(capacity: 1)
  let ids: UnsafeMutablePointer<Int32>
  let bytes: UnsafeMutablePointer<UInt8>
  let onRead, onRelease: (() -> Void)?
  init(control: FakeSessionCapture, state: ElectronNativeBrowserStateV1) {
    let data = control.bytes ?? (try! control.session.encodeForPreparation())
    ids = .allocate(capacity: max(1,control.ids.count)); bytes = .allocate(capacity: max(1,data.count))
    onRead = control.onRead; onRelease = control.onRelease
    control.ids.withUnsafeBufferPointer { if let base = $0.baseAddress { ids.initialize(from: base, count: $0.count) } }
    data.withUnsafeBytes { if let base = $0.bindMemory(to: UInt8.self).baseAddress { bytes.initialize(from: base, count: $0.count) } }
    var value = ElectronNativeBrowserSessionViewV1(struct_size: 96, abi_version: 1, state: state,
      presentation_revision: control.revision, flags: control.flags, encoding_status: control.encodingStatus,
      web_contents_ids: control.ids.isEmpty ? nil : UnsafePointer(ids), tab_count: UInt64(control.ids.count),
      session_json: data.isEmpty ? nil : UnsafePointer(bytes), session_length: UInt64(data.count), warnings: control.warnings, reserved: 0)
    control.mutate?(&value); view.initialize(to: value)
  }
  deinit {
    XCTAssertFalse(Thread.isMainThread)
    view.deinitialize(count: 1); view.deallocate(); ids.deallocate(); bytes.deallocate(); onRelease?()
  }
}
extension FakeBrowser {
  static func addingSessionCapture(_ base: ElectronNativeBrowserAPIv1) -> ElectronNativeBrowserAPIv1 {
    var api = base; api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_SESSION_CAPTURE)
    api.copy_session = { host, output in
      XCTAssertTrue(Thread.isMainThread)
      let fake = FakeBrowser.from(host), control = fake.sessionCapture
      control.copies += 1; output?.pointee = nil
      if control.produceValue {
        let value = FakeCapturedValue(control: control, state: fake.state)
        output?.pointee = OpaquePointer(Unmanaged.passRetained(value).toOpaque())
      }
      return control.status
    }
    api.session_view = { pointer in
      XCTAssertFalse(Thread.isMainThread)
      let value = Unmanaged<FakeCapturedValue>.fromOpaque(UnsafeRawPointer(pointer!)).takeUnretainedValue()
      value.onRead?(); return UnsafePointer(value.view)
    }
    api.release_session = { pointer in Unmanaged<FakeCapturedValue>.fromOpaque(UnsafeRawPointer(pointer!)).release() }
    return api
  }
}

// C ABI transport/ownership only; these doubles never implement browser capture.
final class NativeBrowserSessionCaptureTests: XCTestCase {
  @MainActor private func client(_ fake: FakeBrowser) throws -> NativeBrowserClient {
    fake.state.tab_count = 2
    return try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.addingSessionCapture(FakeBrowser.api))
  }
  @MainActor func testOwnedCaptureRetainsExactMappingMetadataAndSourceRevisionsWithoutCommands() async throws {
    let fake = FakeBrowser(), client = try client(fake)
    defer { try? client.close() }
    let before = try client.readSnapshot(), captured = try await client.readSessionCapture()
    XCTAssertEqual(captured.webContentsIDs, [100,101])
    XCTAssertEqual(captured.session.tabs.map(\.id), [.init("tab-0"), .init("tab-1")])
    XCTAssertEqual(captured.session.activeTabId, .init("tab-0"))
    XCTAssertEqual(captured.session.tabs[0].metadataJSON, #"{"é":1,"e\u0301":2,"nested":null}"#)
    XCTAssertEqual(captured.snapshot.modelRevision, before.modelRevision)
    XCTAssertEqual(captured.snapshot.layoutRevision, before.layoutRevision)
    XCTAssertEqual(captured.snapshot.presentationRevision, 300)
    XCTAssertFalse(captured.isOffTheRecord); XCTAssertTrue(captured.warnings.isEmpty)
    fake.sessionCapture.session.tabs[0].url = "changed"; fake.state.model_revision += 1
    XCTAssertEqual(captured.session.tabs[0].url, "about:blank#capture-one")
    XCTAssertEqual(try client.activation(of: 100, expecting: before).commandID, 1)
    XCTAssertEqual(fake.createCalls, 0); XCTAssertEqual(fake.activations, 0); XCTAssertEqual(fake.catalogCopies, 0)
  }
  @MainActor func testPrivateCaptureAndEveryWarningRemainExplicit() async throws {
    let fake = FakeBrowser(), client = try client(fake)
    defer { try? client.close() }
    for flags: UInt32 in [0,1] {
      for warning: UInt32 in 0...7 {
        fake.sessionCapture.flags = flags; fake.sessionCapture.warnings = warning
        let value = try await client.readSessionCapture()
        XCTAssertEqual(value.isOffTheRecord, flags == 1)
        XCTAssertEqual(value.warnings.rawValue, warning)
        XCTAssertEqual(value.warnings.contains(.postHistory), warning & 1 != 0)
        XCTAssertEqual(value.warnings.contains(.faviconsTruncated), warning & 2 != 0)
        XCTAssertEqual(value.warnings.contains(.externalOpener), warning & 4 != 0)
      }
    }
    XCTAssertEqual(fake.createCalls, 0)
  }
  @MainActor func testEmptyWindowCanRetainPreservedEmptyGroupData() async throws {
    let fake = FakeBrowser(), client = try client(fake)
    defer { try? client.close() }
    fake.state.tab_count = 0; fake.state.active_web_contents_id = -1
    fake.sessionCapture.ids = []; fake.sessionCapture.session = .init(tabs: [])
    var group = NativeBrowserRestorationSession.Group(id: .init("native-group-31"))
    group.nativeGroupId = 31; group.title = ""; group.preserveWhenEmpty = true; group.tabIds = []
    group.metadataJSON = #"{"sol":{"group":{"id":"saved-project","kind":"project-chat"}}}"#
    fake.sessionCapture.session.groups = [group]
    let value = try await client.readSessionCapture()
    XCTAssertTrue(value.webContentsIDs.isEmpty); XCTAssertTrue(value.session.tabs.isEmpty)
    XCTAssertNil(value.session.activeTabId); XCTAssertEqual(value.session.groups?.first?.title, "")
    XCTAssertEqual(value.session.groups?.first?.preserveWhenEmpty, true)
    XCTAssertEqual(value.session.groups?.first?.metadataJSON, group.metadataJSON)
  }
  @MainActor func testHistoryFlagsGroupsLayoutAndOpaqueValuesSurviveWorkerDecode() async throws {
    let fake = FakeBrowser(), client = try client(fake)
    defer { try? client.close() }
    fake.sessionCapture.session.tabs[0].navigationHistory = .init(entries: [
      .init(url: "about:blank#first",title:"First"),.init(url:"about:blank#second",title:"")], activeIndex: 1)
    fake.sessionCapture.session.tabs[0].pinned = true
    fake.sessionCapture.session.tabs[1].muted = true; fake.sessionCapture.session.tabs[1].frozen = true
    fake.sessionCapture.session.tabs[1].discarded = true; fake.sessionCapture.session.tabs[1].autoDiscardable = false
    fake.sessionCapture.session.tabs[1].openerTabId = .init("tab-0")
    fake.sessionCapture.session.layout = .init(slots:[.init(id:.init("slot"),root:.split(id:.init("split"),axis:.horizontal,
      children:[.leaf(id:.init("a"),tabId:.init("tab-0")),.leaf(id:.init("b"),tabId:.init("tab-1"),metadataJSON:"null")],sizes:[0.4,0.6]))])
    let result = try await client.readSessionCapture()
    XCTAssertEqual(result.session.tabs[0].navigationHistory?.activeIndex, 1)
    XCTAssertEqual(result.session.tabs[0].navigationHistory?.entries[1].title, "")
    XCTAssertEqual(result.session.tabs[1].autoDiscardable, false); XCTAssertEqual(result.session.tabs[1].openerTabId, .init("tab-0"))
    XCTAssertEqual(result.session.layout?.slots.count, 1)
  }
  @MainActor func testNativeCopyAndEncodingErrorsReleaseValuesWithoutFallback() async throws {
    let fake = FakeBrowser(), client = try client(fake)
    defer { try? client.close() }
    for encode in [false,true] {
      let released = expectation(description: "failed capture released")
      fake.sessionCapture.onRelease = { released.fulfill() }
      fake.sessionCapture.status = encode ? 0 : UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
      fake.sessionCapture.encodingStatus = encode ? UInt32(ELECTRON_NATIVE_BROWSER_LIMIT_EXCEEDED) : 0
      do { _ = try await client.readSessionCapture(); XCTFail() }
      catch { XCTAssertEqual((error as? NativeBrowserFailure)?.code, UInt32(encode ? ELECTRON_NATIVE_BROWSER_LIMIT_EXCEEDED : ELECTRON_NATIVE_BROWSER_BUSY)) }
      await fulfillment(of: [released], timeout: 5)
    }
    XCTAssertEqual(fake.catalogCopies, 0); XCTAssertEqual(fake.createCalls, 0)
  }
  @MainActor func testMissingCapabilityPointersAndClosedClientDoNotRead() async throws {
    for missing in 0..<4 {
      let fake = FakeBrowser(); var api = FakeBrowser.addingSessionCapture(FakeBrowser.api)
      if missing == 0 { api.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_SESSION_CAPTURE) }
      if missing == 1 { api.copy_session = nil }
      if missing == 2 { api.session_view = nil }
      if missing == 3 { api.release_session = nil }
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
      do { _ = try await client.readSessionCapture(); XCTFail() } catch { XCTAssertEqual(error as? NativeBrowserClientError, .missingCapability) }
      try client.close()
      do { _ = try await client.readSessionCapture(); XCTFail() } catch { XCTAssertEqual(error as? NativeBrowserClientError, .closed) }
      XCTAssertEqual(fake.sessionCapture.copies, 0)
    }
  }
  @MainActor func testMalformedViewsRejectBeforeDereferencingSpans() async throws {
    let fake = FakeBrowser(), client = try client(fake)
    defer { try? client.close() }
    for mode in 0..<12 {
      fake.sessionCapture.mutate = { value in
        switch mode {
        case 0: value.struct_size = 8
        case 1: value.abi_version = 9
        case 2: value.flags = 2
        case 3: value.warnings = 8
        case 4: value.state.reserved = 1
        case 5: value.reserved = 1
        case 6: value.tab_count = UInt64.max
        case 7: value.web_contents_ids = nil
        case 8: value.session_json = nil
        case 9: value.session_length = UInt64.max
        case 10: value.presentation_revision = 0
        default: value.state.active_web_contents_id = 999
        }
      }
      do { _ = try await client.readSessionCapture(); XCTFail("Malformed case \(mode)") }
      catch { XCTAssertEqual(error as? NativeBrowserClientError, .invalidABI) }
    }
  }
  @MainActor func testInvalidIDsSavedKeysAndInvalidJSONDoNotInventMapping() async throws {
    let fake = FakeBrowser(), client = try client(fake)
    defer { try? client.close() }
    for ids: [Int32] in [[100,100],[100,0],[100,-1]] {
      fake.sessionCapture.ids = ids
      do { _ = try await client.readSessionCapture(); XCTFail() } catch { XCTAssertEqual(error as? NativeBrowserClientError, .invalidABI) }
    }
    fake.sessionCapture.ids = [100,101]
    fake.sessionCapture.session.tabs[0].id = .init("wrong-index")
    do { _ = try await client.readSessionCapture(); XCTFail() } catch { XCTAssertEqual(error as? NativeBrowserClientError, .invalidABI) }
    for data in [Data("{}".utf8),Data("invalid".utf8),Data([0xff]),Data()] {
      fake.sessionCapture.bytes = data
      do { _ = try await client.readSessionCapture(); XCTFail() } catch { XCTAssertEqual(error as? NativeBrowserClientError, .invalidABI) }
    }
    fake.sessionCapture.produceValue = false
    do { _ = try await client.readSessionCapture(); XCTFail() } catch { XCTAssertEqual(error as? NativeBrowserClientError, .invalidABI) }
  }
  @MainActor func testCancellationAndShutdownWhileReadingReleasePureValueWithoutDelivery() async throws {
    for cancel in [true,false] {
      let fake = FakeBrowser(), client = try client(fake)
      let reading = expectation(description:"reading"), released = expectation(description:"released")
      let barrier = DispatchSemaphore(value:0)
      fake.sessionCapture.onRead = { reading.fulfill(); XCTAssertEqual(barrier.wait(timeout:.now()+5),.success) }
      fake.sessionCapture.onRelease = { released.fulfill() }
      let task = Task { try await client.readSessionCapture() }
      await fulfillment(of:[reading],timeout:5)
      if cancel { task.cancel() } else { try client.close() }
      barrier.signal()
      do { _ = try await task.value; XCTFail() }
      catch { if cancel { XCTAssertTrue(error is CancellationError) } else { XCTAssertEqual(error as? NativeBrowserClientError,.closed) } }
      await fulfillment(of:[released],timeout:5)
      if cancel { try client.close() }
      XCTAssertEqual(fake.sessionCapture.copies,1); XCTAssertEqual(fake.closed,1)
    }
  }
  func testDepthGuardIgnoresQuotedMetadataButRejectsExcessiveNesting() throws {
    try validateSessionCaptureJSONDepth(Data(#"{"text":"[{}]\\\"[]"}"#.utf8))
    try validateSessionCaptureJSONDepth(Data((String(repeating:"[",count:128)+"0"+String(repeating:"]",count:128)).utf8))
    for value in [String(repeating:"[",count:129)+"0"+String(repeating:"]",count:129),"]","[","\"unterminated"] {
      XCTAssertThrowsError(try validateSessionCaptureJSONDepth(Data(value.utf8)))
    }
  }
  func testReadOnlyCaptureABIAppendsWithoutMovingRestore() {
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserSessionViewV1>.size,96)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of:\.copy_session),352)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of:\.session_view),360)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of:\.release_session),368)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of:\.restore_window),328)
    XCTAssertGreaterThanOrEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.size,376)
  }
}
