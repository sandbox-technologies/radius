import CElectronNativeBrowser
import XCTest
import os
@testable import RadiusBrowserBridge

private struct RestoreHooks {
  var onPrepare: (() -> Void)?
  var onPlanRelease: (() -> Void)?
  var onRead: (() -> Void)?
  var onResultRelease: (() -> Void)?
}
private let restoreHooks = OSAllocatedUnfairLock(uncheckedState: RestoreHooks())
private final class FakeRestorePlan {
  let bytes: Data
  let release: (() -> Void)?
  init(_ bytes: Data, release: (() -> Void)?) { self.bytes = bytes; self.release = release }
  deinit { XCTAssertFalse(Thread.isMainThread); release?() }
}
final class FakeRestoration {
  struct Received: Equatable {
    let id, model, layout: UInt64
    let maxTabs, flags: UInt32
    let bytes: Data
  }
  var calls: [Received] = []
  var status: UInt32 = 0
  var ids: [Int32] = [701]
  var entered = true
  var diagnosticStatus: UInt32 = 0
  var diagnosticBytes: Data?
  var mutateView: ((inout ElectronNativeBrowserRestoreResultViewV1) -> Void)?
}
private final class FakeRestoreResult {
  let view = UnsafeMutablePointer<ElectronNativeBrowserRestoreResultViewV1>.allocate(capacity: 1)
  let ids: UnsafeMutablePointer<Int32>
  let bytes: UnsafeMutablePointer<UInt8>
  let hooks: RestoreHooks
  init(control: FakeRestoration, state: ElectronNativeBrowserStateV1, replayed: Bool) {
    hooks = restoreHooks.withLockUnchecked { $0 }
    let values = control.entered ? control.ids : []
    let tabs: [[String: Any]] = values.enumerated().map { index, id in
      id > 0 ? ["index": index, "webContentsId": id, "restored": true] : ["index": index, "skippedReason": "invalidUrl", "restored": false]
    }
    let diagnostic: [String: Any] = ["requestedTabCount": values.count,
      "attemptedTabCount": values.count, "restoredTabCount": values.filter { $0 > 0 }.count,
      "skippedTabCount": values.filter { $0 == 0 }.count, "requestedGroupCount": 0,
      "restoredGroupCount": 0, "skippedGroupCount": 0, "requestedOpenerCount": 0,
      "restoredOpenerCount": 0, "skippedOpenerCount": 0, "requestedLayout": false,
      "restoredLayout": false, "tabs": tabs]
    let payload = control.entered ? (control.diagnosticBytes ?? (try! JSONSerialization.data(withJSONObject: diagnostic))) : Data()
    ids = .allocate(capacity: max(1, values.count)); bytes = .allocate(capacity: max(1, payload.count))
    values.withUnsafeBufferPointer { if let p = $0.baseAddress { ids.initialize(from: p, count: $0.count) } }
    payload.withUnsafeBytes { p in if let base = p.bindMemory(to: UInt8.self).baseAddress { bytes.initialize(from: base, count: p.count) } }
    var result = ElectronNativeBrowserRestoreResultViewV1(struct_size: 96, abi_version: 1,
      command: .init(status: control.status, changed: values.isEmpty ? 0 : 1, replayed: replayed ? 1 : 0, reserved: 0, state: state),
      restored_ids_by_tab_index: values.isEmpty ? nil : UnsafePointer(ids), tab_count: UInt64(values.count),
      diagnostics_json: payload.isEmpty ? nil : UnsafePointer(bytes), diagnostics_length: UInt64(payload.count),
      diagnostics_status: control.diagnosticStatus, has_data: control.entered ? 1 : 0)
    control.mutateView?(&result); view.initialize(to: result)
  }
  deinit {
    XCTAssertFalse(Thread.isMainThread)
    view.deinitialize(count: 1); view.deallocate(); ids.deallocate(); bytes.deallocate()
    hooks.onResultRelease?()
  }
}
extension FakeBrowser {
  static var restorationAPI: ElectronNativeBrowserAPIv1 {
    var api = Self.api; api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_RESTORE)
    api.prepare_restore = { bytes, count, output in
      XCTAssertFalse(Thread.isMainThread)
      let hooks = restoreHooks.withLockUnchecked { $0 }; hooks.onPrepare?()
      let plan = FakeRestorePlan(Data(bytes: bytes!, count: Int(count)), release: hooks.onPlanRelease)
      output?.pointee = OpaquePointer(Unmanaged.passRetained(plan).toOpaque()); return 0
    }
    api.release_restore_plan = { pointer in Unmanaged<FakeRestorePlan>.fromOpaque(UnsafeRawPointer(pointer!)).release() }
    api.restore_window = { host, pointer, output in
      XCTAssertTrue(Thread.isMainThread)
      let fake = FakeBrowser.from(host), c = pointer!.pointee, control = fake.restoration
      let plan = Unmanaged<FakeRestorePlan>.fromOpaque(UnsafeRawPointer(c.plan!)).takeUnretainedValue()
      let received = FakeRestoration.Received(id: c.command_id, model: c.expected_model_revision,
        layout: c.expected_layout_revision, maxTabs: c.max_tabs, flags: c.flags, bytes: plan.bytes)
      let replayed = control.calls.contains(received); control.calls.append(received)
      let result = FakeRestoreResult(control: control, state: fake.state, replayed: replayed)
      output?.pointee = OpaquePointer(Unmanaged.passRetained(result).toOpaque()); return control.status
    }
    api.restore_result_view = { pointer in
      XCTAssertFalse(Thread.isMainThread)
      let result = Unmanaged<FakeRestoreResult>.fromOpaque(UnsafeRawPointer(pointer!)).takeUnretainedValue()
      result.hooks.onRead?(); return UnsafePointer(result.view)
    }
    api.release_restore_result = { pointer in Unmanaged<FakeRestoreResult>.fromOpaque(UnsafeRawPointer(pointer!)).release() }
    return api
  }
}

// Transport/ownership tests, not a second implementation of session restore.
final class NativeBrowserRestorationTests: XCTestCase {
  override func tearDown() { restoreHooks.withLockUnchecked { $0 = RestoreHooks() }; super.tearDown() }
  private func saved(_ count: Int = 1) -> NativeBrowserRestorationSession {
    .init(tabs: (0..<count).map { .init(id: .init("tab-\($0)"), url: "https://example.test/\($0)") })
  }
  func testStableBrowserTabIDsSurviveDecodeAndWorkerPreparation() async throws {
    let session = try JSONDecoder().decode(NativeBrowserRestorationSession.self,
      from: Data(#"{"tabs":[{"id":"tab-0","browserTabId":41,"url":"about:blank"},{"id":"tab-1","url":"about:blank"}]}"#.utf8))
    XCTAssertEqual(session.tabs[0].browserTabId, 41)
    XCTAssertNil(session.tabs[1].browserTabId)
    let bytes = try await Task.detached { try session.encodeForPreparation() }.value
    let envelope = try JSONSerialization.jsonObject(with: bytes) as! [String: Any]
    let tabs = (envelope["window"] as! [String: Any])["tabs"] as! [[String: Any]]
    XCTAssertEqual(tabs[0]["browserTabId"] as? Int, 41)
    XCTAssertEqual(tabs[0]["id"] as? String, "tab-0")
    XCTAssertNil(tabs[1]["browserTabId"])
  }
  func testInvalidStableBrowserTabIDsNeverReachNativePreparation() throws {
    for id: Int32 in [0, -1, .min] {
      var session = saved(); session.tabs[0].browserTabId = id
      XCTAssertThrowsError(try session.encodeForPreparation())
    }
    for value in ["2147483648", "1.5", #""41""#] {
      XCTAssertThrowsError(try JSONDecoder().decode(NativeBrowserRestorationSession.self,
        from: Data((#"{"tabs":[{"id":"tab-0","url":"about:blank","browserTabId":"# + value + "}]}").utf8)))
    }
    XCTAssertNoThrow(try saved().encodeForPreparation())
  }
  @MainActor func testWorkerPreparationOwnsBytesOriginalFencesPolicyAndSharedCommandSequence() async throws {
    let fake = FakeBrowser(), client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.restorationAPI)
    defer { try? client.close() }
    let shown = try client.readSnapshot()
    _ = try client.activation(of: 100, expecting: shown)
    var data = saved(), options = NativeBrowserRestorationOptions()
    data.tabs[0].metadataJSON = #"{"é":1,"e\u0301":2,"nested":null}"#
    options.maxTabs = 12; options.allowPopups = false; options.allowChromeHistory = true
    options.allowChromeSettings = true; options.allowChromeWebUI = true
    let request = try await client.restoration(data, options: options, expecting: shown)
    data.tabs[0].url = "https://changed.test"; options.maxTabs = 99
    fake.state.model_revision += 8
    let result = try await client.execute(request)
    XCTAssertTrue(result.succeeded); XCTAssertEqual(result.restoredIDs, [701])
    let received = try XCTUnwrap(fake.restoration.calls.first)
    XCTAssertEqual(received.id, 2); XCTAssertEqual(received.model, shown.modelRevision)
    XCTAssertEqual(received.layout, shown.layoutRevision); XCTAssertEqual(received.maxTabs, 12); XCTAssertEqual(received.flags, 14)
    let envelope = try JSONSerialization.jsonObject(with: received.bytes) as! [String: Any]
    let window = envelope["window"] as! [String: Any], tab = (window["tabs"] as! [[String: Any]])[0]
    XCTAssertEqual(tab["url"] as? String, "https://example.test/0")
    XCTAssertEqual(tab["metadataJSON"] as? String, #"{"é":1,"e\u0301":2,"nested":null}"#)
    XCTAssertEqual(envelope["schemaVersion"] as? Int, 1)
    XCTAssertNil(window["restoreId"]); XCTAssertNil(window["partition"]); XCTAssertNil(window["preloadPath"])
    let replay = try await client.execute(request)
    XCTAssertTrue(replay.command.replayed); XCTAssertEqual(replay.restoredIDs, result.restoredIDs)
    XCTAssertEqual(fake.restoration.calls, [received, received]); XCTAssertEqual(fake.createCalls, 0)
  }
  func testSavedKeysRemainByteExactAndAllSavedFieldsEncodeWithoutLegacyModelIDs() async throws {
    let a = NativeBrowserSessionKey("é"), b = NativeBrowserSessionKey("e\u{301}")
    XCTAssertNotEqual(a, b); XCTAssertEqual(Set([a,b]).count, 2)
    var session = NativeBrowserRestorationSession(tabs: [.init(id: a, url: "about:blank"), .init(id: b, url: "https://example.test")])
    session.activeTabId = b
    session.tabs[0].navigationHistory = .init(entries: [.init(url: "https://example.test/one", title: "One"), .init(url: "https://example.test/two")], activeIndex: 0)
    session.tabs[0].favicons = ["https://example.test/icon.png"]
    session.tabs[1].groupId = .init("group"); session.tabs[1].openerTabId = a
    session.tabs[1].restoreDisposition = .onDemand; session.tabs[1].frozen = true
    session.tabs[1].autoDiscardable = false; session.tabs[1].restoreToken = .init("live-token")
    var group = NativeBrowserRestorationSession.Group(id: .init("group"))
    group.title = ""; group.color = .cyan; group.tabIds = [b]; group.preserveWhenEmpty = true
    session.groups = [group]
    session.layout = .init(slots: [.init(id: .init("slot"), root: .split(id: .init("split"), axis: .horizontal,
      children: [.leaf(id: .init("left"), tabId: a), .leaf(id: .init("right"), tabId: b)], sizes: [0.4,0.6]))])
    let data = try await Task.detached { try session.encodeForPreparation() }.value
    let root = try JSONSerialization.jsonObject(with: data) as! [String: Any]
    let window = root["window"] as! [String: Any], tabs = window["tabs"] as! [[String: Any]]
    XCTAssertEqual((tabs[0]["navigationHistory"] as! [String: Any])["activeIndex"] as? Int, 0)
    XCTAssertEqual(tabs[1]["restoreDisposition"] as? String, "on-demand")
    XCTAssertEqual(tabs[1]["autoDiscardable"] as? Bool, false)
    XCTAssertEqual((window["groups"] as! [[String: Any]])[0]["title"] as? String, "")
    XCTAssertEqual(Data((tabs[0]["id"] as! String).utf8), Data(a.value.utf8))
    XCTAssertEqual(Data((tabs[1]["id"] as! String).utf8), Data(b.value.utf8))
  }
  @MainActor func testPartialFailureKeepsHolesAndNeverAutomaticallyRetries() async throws {
    let fake = FakeBrowser(); fake.restoration.status = UInt32(ELECTRON_NATIVE_BROWSER_MUTATION_FAILED); fake.restoration.ids = [701,0,703]
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.restorationAPI)
    defer { try? client.close() }
    let request = try await client.restoration(saved(3), expecting: client.readSnapshot())
    let result = try await client.execute(request)
    XCTAssertFalse(result.succeeded); XCTAssertTrue(result.enteredEngine); XCTAssertTrue(result.command.changed)
    XCTAssertEqual(result.restoredIDs, [701,nil,703]); XCTAssertEqual(result.sourceKeys, saved(3).tabs.map(\.id))
    XCTAssertEqual(result.diagnostics?.skippedTabCount, 1); XCTAssertNil(result.command.snapshot)
    XCTAssertEqual(fake.restoration.calls.count, 1); XCTAssertEqual(fake.createCalls, 0)
  }
  @MainActor func testRejectedAndEmptyRestoresAreNotConfused() async throws {
    let fake = FakeBrowser(), client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.restorationAPI)
    defer { try? client.close() }
    fake.restoration.ids = []; fake.restoration.entered = false; fake.restoration.status = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION)
    let request = try await client.restoration(saved(), expecting: client.readSnapshot())
    let rejected = try await client.execute(request)
    XCTAssertFalse(rejected.enteredEngine); XCTAssertTrue(rejected.command.isStaleRevision)
    XCTAssertTrue(rejected.restoredIDs.isEmpty); XCTAssertNil(rejected.diagnostics)
    fake.restoration.entered = true; fake.restoration.status = 0
    let empty = try await client.execute(client.restoration(saved(0), expecting: client.readSnapshot()))
    XCTAssertTrue(empty.enteredEngine); XCTAssertTrue(empty.succeeded); XCTAssertFalse(empty.command.changed)
  }
  @MainActor func testDiagnosticEncodingDecodingAndCountFailuresPreserveCommittedIdentities() async throws {
    let fake = FakeBrowser(), client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.restorationAPI)
    defer { try? client.close() }
    let request = try await client.restoration(saved(), expecting: client.readSnapshot())
    for mode in 0..<3 {
      fake.restoration.diagnosticStatus = mode == 0 ? UInt32(ELECTRON_NATIVE_BROWSER_LIMIT_EXCEEDED) : 0
      fake.restoration.diagnosticBytes = Data((mode == 1 ? "not json" : "{}").utf8)
      let result = try await client.execute(request)
      XCTAssertTrue(result.command.succeeded); XCTAssertFalse(result.succeeded)
      XCTAssertEqual(result.restoredIDs, [701]); XCTAssertNotNil(result.diagnosticsFailure)
    }
    XCTAssertEqual(fake.restoration.calls.count, 3)
  }
  @MainActor func testMalformedBorrowedSpansAndReceiptsAreRejectedBeforeReadingMemory() async throws {
    let fake = FakeBrowser(), client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.restorationAPI)
    defer { try? client.close() }
    let request = try await client.restoration(saved(), expecting: client.readSnapshot())
    for mode in 0..<9 {
      fake.restoration.mutateView = { value in
        switch mode {
        case 0: value.struct_size = 8
        case 1: value.abi_version = 9
        case 2: value.command.status = 99
        case 3: value.has_data = 2
        case 4: value.tab_count = UInt64.max
        case 5: value.restored_ids_by_tab_index = nil
        case 6: value.diagnostics_length = UInt64.max
        case 7: value.command.changed = 0
        default: value.command.reserved = 1
        }
      }
      do { _ = try await client.execute(request); XCTFail("Malformed ABI accepted: \(mode)") }
      catch { XCTAssertEqual(error as? NativeBrowserClientError, .invalidABI) }
    }
  }
  @MainActor func testCapabilityForeignOwnerClosedClientAndOversizePreparationNeverDispatch() async throws {
    for missing in 0..<6 {
      let fake = FakeBrowser(); var api = FakeBrowser.restorationAPI
      switch missing {
      case 0: api.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_RESTORE)
      case 1: api.prepare_restore = nil
      case 2: api.release_restore_plan = nil
      case 3: api.restore_window = nil
      case 4: api.restore_result_view = nil
      default: api.release_restore_result = nil
      }
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
      do { _ = try await client.restoration(saved(), expecting: client.readSnapshot()); XCTFail() }
      catch { XCTAssertEqual(error as? NativeBrowserClientError, .missingCapability) }
      XCTAssertEqual(try client.activation(of: 100, expecting: client.readSnapshot()).commandID, 1)
      try client.close(); XCTAssertTrue(fake.restoration.calls.isEmpty)
    }
    let one = FakeBrowser(), two = FakeBrowser()
    let a = try NativeBrowserClient(nativeContentView: one.nativeView, api: FakeBrowser.restorationAPI)
    let b = try NativeBrowserClient(nativeContentView: two.nativeView, api: FakeBrowser.restorationAPI)
    defer { try? a.close(); try? b.close() }
    do { _ = try await b.restoration(saved(), expecting: a.readSnapshot()); XCTFail() }
    catch { XCTAssertEqual(error as? NativeBrowserClientError, .wrongClient) }
    var giant = saved(); giant.tabs[0].metadataJSON = String(repeating: "x", count: 4*1024*1024+1)
    for data in [giant, saved(5001), .init(tabs: [saved().tabs[0], saved().tabs[0]])] {
      do { _ = try await a.restoration(data, expecting: a.readSnapshot()); XCTFail() }
      catch { XCTAssertNotNil(error as? NativeBrowserFailure) }
    }
    let request = try await a.restoration(saved(), expecting: a.readSnapshot()); XCTAssertEqual(request.commandID, 1)
    do { _ = try await b.execute(request); XCTFail() } catch { XCTAssertEqual(error as? NativeBrowserClientError, .wrongClient) }
    try a.close()
    do { _ = try await a.execute(request); XCTFail() } catch { XCTAssertEqual(error as? NativeBrowserClientError, .closed) }
    XCTAssertTrue(one.restoration.calls.isEmpty && two.restoration.calls.isEmpty)
  }
  @MainActor func testCancellationDuringPreparationReleasesWorkerPlanWithoutAllocatingID() async throws {
    let prepared = expectation(description: "preparation worker"), released = expectation(description: "plan released")
    let barrier = DispatchSemaphore(value: 0)
    restoreHooks.withLockUnchecked { hooks in
      hooks.onPrepare = { prepared.fulfill(); XCTAssertEqual(barrier.wait(timeout: .now()+5), .success) }
      hooks.onPlanRelease = { released.fulfill() }
    }
    let fake = FakeBrowser(), client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.restorationAPI)
    defer { try? client.close() }
    let shown = try client.readSnapshot(), session = saved()
    let task = Task { try await client.restoration(session, expecting: shown) }
    await fulfillment(of: [prepared], timeout: 5)
    task.cancel(); barrier.signal()
    do { _ = try await task.value; XCTFail() } catch { XCTAssertTrue(error is CancellationError) }
    await fulfillment(of: [released], timeout: 5)
    XCTAssertEqual(try client.activation(of: 100, expecting: shown).commandID, 1)
    XCTAssertTrue(fake.restoration.calls.isEmpty)
  }
  @MainActor func testCancellationAndCloseAfterNativeEntryStillReturnCommittedReceipt() async throws {
    let reading = expectation(description: "off-main result read"), released = expectation(description: "result released")
    let barrier = DispatchSemaphore(value: 0)
    restoreHooks.withLockUnchecked { hooks in
      hooks.onRead = { reading.fulfill(); XCTAssertEqual(barrier.wait(timeout: .now()+5), .success) }
      hooks.onResultRelease = { released.fulfill() }
    }
    let fake = FakeBrowser(), client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.restorationAPI)
    let request = try await client.restoration(saved(), expecting: client.readSnapshot())
    let task = Task { try await client.execute(request) }
    await fulfillment(of: [reading], timeout: 5)
    task.cancel(); try client.close(); barrier.signal()
    let result = try await task.value
    XCTAssertEqual(result.restoredIDs, [701]); XCTAssertTrue(result.succeeded)
    await fulfillment(of: [released], timeout: 5)
    XCTAssertEqual(fake.closed, 1); XCTAssertEqual(fake.restoration.calls.count, 1)
  }
  func testDepthFanoutHistoryAndUTF8LimitsRejectBeforeRecursiveEncoding() async throws {
    var deep = NativeBrowserRestorationSession.Node.leaf(id: .init("root"), tabId: .init("tab-0"))
    for index in 0..<66 { deep = .split(id: .init("split-\(index)"), axis: .vertical,
      children: [deep, .leaf(id: .init("other-\(index)"), tabId: .init("tab-0"))]) }
    var deepSession = saved(); deepSession.layout = .init(slots: [.init(id: .init("slot"), root: deep)])
    var history = saved(); history.tabs[0].navigationHistory = .init(entries: Array(repeating: .init(url: "about:blank"), count: 101), activeIndex: 0)
    var key = saved(); key.tabs[0].id = .init(String(repeating: "🌈", count: 129))
    var icons = saved()
    icons.tabs[0].favicons = Array(repeating: "about:blank", count: Int(ELECTRON_NATIVE_BROWSER_MAX_SESSION_FAVICONS) + 1)
    for input in [deepSession, history, key, icons] {
      do { _ = try await Task.detached { try input.encodeForPreparation() }.value; XCTFail() }
      catch { XCTAssertNotNil(error as? NativeBrowserFailure) }
    }
  }
  @MainActor func testCancelledPreparedRequestNeverEntersNativeMutation() async throws {
    let fake = FakeBrowser(), client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.restorationAPI)
    defer { try? client.close() }
    let request = try await client.restoration(saved(), expecting: client.readSnapshot())
    let task = Task { try await client.execute(request) }
    task.cancel()
    do { _ = try await task.value; XCTFail() } catch { XCTAssertTrue(error is CancellationError) }
    XCTAssertTrue(fake.restoration.calls.isEmpty)
  }
  @MainActor func testClosedDuringPreparationRejectsAndReleasesWithoutMutation() async throws {
    let preparing = expectation(description: "preparing"), released = expectation(description: "plan release")
    let barrier = DispatchSemaphore(value: 0)
    restoreHooks.withLockUnchecked { hooks in
      hooks.onPrepare = { preparing.fulfill(); XCTAssertEqual(barrier.wait(timeout: .now()+5), .success) }
      hooks.onPlanRelease = { released.fulfill() }
    }
    let fake = FakeBrowser(), client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.restorationAPI)
    let shown = try client.readSnapshot(), data = saved()
    let task = Task { try await client.restoration(data, expecting: shown) }
    await fulfillment(of: [preparing], timeout: 5)
    try client.close(); barrier.signal()
    do { _ = try await task.value; XCTFail() } catch { XCTAssertEqual(error as? NativeBrowserClientError, .closed) }
    await fulfillment(of: [released], timeout: 5)
    XCTAssertTrue(fake.restoration.calls.isEmpty)
  }
  func testRestorationABIIsAppendedWithoutMovingPriorMembers() {
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserRestoreV1>.size, 40)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserRestoreResultViewV1>.size, 96)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.prepare_restore), 312)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.restore_window), 328)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.release_restore_result), 344)
    XCTAssertGreaterThanOrEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.size, 352)
  }
}
