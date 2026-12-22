import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

final class FakeDuplication {
  struct Received: Equatable {
    let id, model, layout: UInt64
    let source: Int32
    let flags: UInt32
  }
  var calls: [Received] = []
  var status: UInt32 = 0
  var committedID: Int32?
  var mutations = 0
  var last: Received?
  var receipt: ElectronNativeBrowserCreateResultV1?
  var mutateResult: ((inout ElectronNativeBrowserCreateResultV1) -> Void)?
}

extension FakeBrowser {
  static func addingDuplication(_ base: ElectronNativeBrowserAPIv1) -> ElectronNativeBrowserAPIv1 {
    var table = base
    table.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_DUPLICATE)
    table.duplicate_tab = { host, input, output in
      let fake = FakeBrowser.from(host), control = fake.duplication, command = input!.pointee
      let received = FakeDuplication.Received(id: command.command_id,
        model: command.expected_model_revision, layout: command.expected_layout_revision,
        source: command.web_contents_id, flags: command.flags)
      control.calls.append(received)
      if control.last == received, var result = control.receipt {
        result.command.replayed = 1
        output?.pointee = result
        return result.command.status
      }
      let created = control.committedID ?? (control.status == 0 ? 2100 + Int32(control.mutations) : -1)
      if created > 0 {
        control.mutations += 1
        fake.state.model_revision += 1
      }
      // A transport double, not fake Chromium clone/placement/history logic.
      var result = ElectronNativeBrowserCreateResultV1(command: .init(status: control.status,
        changed: created > 0 ? 1 : 0, replayed: 0, reserved: 0, state: fake.state),
        created_web_contents_id: created, reserved: 0)
      control.mutateResult?(&result)
      control.last = received; control.receipt = result
      output?.pointee = result
      return control.status
    }
    return table
  }
}

final class NativeBrowserDuplicationTests: XCTestCase {
  @MainActor func testOwnedSourceFencesAndReplayShareCommandSequenceWithoutURLCreate() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView,
      api: FakeBrowser.addingDuplication(FakeBrowser.api))
    defer { try? client.close() }
    let shown = try client.readSnapshot()
    let activation = try client.activation(of: 100, expecting: shown)
    let request = try client.duplication(100, active: false, expecting: shown)
    XCTAssertEqual(activation.commandID, 1); XCTAssertEqual(request.commandID, 2)
    XCTAssertEqual(request.sourceWebContentsID, 100); XCTAssertFalse(request.active)
    let result = try client.execute(request)
    XCTAssertTrue(result.succeeded); XCTAssertEqual(result.createdWebContentsID, 2100)
    let received = try XCTUnwrap(fake.duplication.calls.first)
    XCTAssertEqual(received, .init(id: 2, model: shown.modelRevision, layout: shown.layoutRevision, source: 100, flags: 0))
    fake.state.model_revision += 10
    let replay = try client.execute(request)
    XCTAssertTrue(replay.command.replayed); XCTAssertEqual(replay.createdWebContentsID, 2100)
    XCTAssertEqual(fake.duplication.mutations, 1); XCTAssertEqual(fake.createCalls, 0)
    let foreground = try client.duplication(101, expecting: shown)
    _ = try client.execute(foreground)
    XCTAssertEqual(fake.duplication.calls.last?.flags, UInt32(ELECTRON_NATIVE_DUPLICATE_ACTIVE))
    XCTAssertEqual(foreground.commandID, 3)
  }

  @MainActor func testInvalidSourcesAndMissingCapabilityDoNotConsumeCommandIDOrFallback() throws {
    for missing in 0..<3 {
      let fake = FakeBrowser()
      var api = FakeBrowser.addingDuplication(FakeBrowser.api)
      if missing == 1 { api.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_DUPLICATE) }
      if missing == 2 { api.duplicate_tab = nil }
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
      defer { try? client.close() }
      let shown = try client.readSnapshot()
      for source: Int32 in [-1, 0] { XCTAssertThrowsError(try client.duplication(source, expecting: shown)) }
      if missing != 0 {
        XCTAssertThrowsError(try client.duplication(100, expecting: shown)) {
          XCTAssertEqual($0 as? NativeBrowserClientError, .missingCapability)
        }
      }
      XCTAssertEqual(try client.activation(of: 100, expecting: shown).commandID, 1)
      XCTAssertTrue(fake.duplication.calls.isEmpty); XCTAssertEqual(fake.createCalls, 0)
    }
  }

  @MainActor func testFailedReceiptsPreserveCommittedIdentityAndNeverAutomaticallyRetry() throws {
    for committed in [false, true] {
      let fake = FakeBrowser()
      fake.duplication.status = UInt32(committed ? ELECTRON_NATIVE_BROWSER_MUTATION_FAILED : ELECTRON_NATIVE_BROWSER_STALE_REVISION)
      fake.duplication.committedID = committed ? 312 : nil
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.addingDuplication(FakeBrowser.api))
      defer { try? client.close() }
      let request = try client.duplication(100, expecting: client.readSnapshot())
      let result = try client.execute(request)
      XCTAssertFalse(result.succeeded); XCTAssertEqual(result.createdWebContentsID, committed ? 312 : nil)
      XCTAssertEqual(fake.duplication.calls.count, 1)
      let replay = try client.execute(request)
      XCTAssertTrue(replay.command.replayed); XCTAssertEqual(replay.createdWebContentsID, result.createdWebContentsID)
      XCTAssertEqual(fake.duplication.mutations, committed ? 1 : 0); XCTAssertEqual(fake.createCalls, 0)
    }
  }

  @MainActor func testForeignSnapshotsRequestsAndClosedClientsRejectBeforeDispatch() throws {
    let a = FakeBrowser(), b = FakeBrowser()
    let first = try NativeBrowserClient(nativeContentView: a.nativeView, api: FakeBrowser.addingDuplication(FakeBrowser.api))
    let second = try NativeBrowserClient(nativeContentView: b.nativeView, api: FakeBrowser.addingDuplication(FakeBrowser.api))
    defer { try? first.close(); try? second.close() }
    let shown = try first.readSnapshot(), request = try first.duplication(100, expecting: shown)
    XCTAssertThrowsError(try second.duplication(100, expecting: shown))
    XCTAssertThrowsError(try second.execute(request))
    try first.close()
    XCTAssertThrowsError(try first.duplication(100, expecting: shown))
    XCTAssertThrowsError(try first.execute(request))
    XCTAssertTrue(a.duplication.calls.isEmpty && b.duplication.calls.isEmpty)
  }

  @MainActor func testMalformedReceiptsCannotBecomeSuccess() throws {
    for field in 0..<7 {
      let fake = FakeBrowser()
      fake.duplication.mutateResult = {
        if field == 0 { $0.command.status = 99 }
        if field == 1 { $0.command.changed = 0 }
        if field == 2 { $0.created_web_contents_id = -1 }
        if field == 3 { $0.command.changed = 2 }
        if field == 4 { $0.command.replayed = 2 }
        if field == 5 { $0.reserved = 1 }
        if field == 6 { $0.command.reserved = 1 }
      }
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.addingDuplication(FakeBrowser.api))
      defer { try? client.close() }
      XCTAssertThrowsError(try client.execute(client.duplication(100, expecting: client.readSnapshot()))) {
        XCTAssertEqual($0 as? NativeBrowserClientError, .invalidABI)
      }
      XCTAssertEqual(fake.duplication.calls.count, 1); XCTAssertEqual(fake.createCalls, 0)
    }
  }

  func testStableAppendABI() {
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserDuplicateV1>.size, 32)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserDuplicateV1>.offset(of: \.web_contents_id), 24)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.duplicate_tab), 304)
    XCTAssertGreaterThanOrEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.size, 312)
    XCTAssertEqual(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.create_tab_after), 296)
  }
}
