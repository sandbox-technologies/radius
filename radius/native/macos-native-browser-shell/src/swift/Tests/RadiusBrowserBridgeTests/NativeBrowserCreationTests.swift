import CElectronNativeBrowser
import XCTest
@testable import ElectronBrowser

final class NativeBrowserCreationTests: XCTestCase {
  func testOrdinaryCreateHasNoInferredOpenerOrGroupAndUsesSharedSequence() async throws {
    try await MainActor.run {
      let fake = FakeBrowser()
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
      defer { try? client.close() }
      let snapshot = try client.readSnapshot()
      let activation = try client.activation(of: 100, expecting: snapshot)
      let creation = try client.creation(.init(url: "https://example.test/🦊"), expecting: snapshot)
      let next = try client.activation(of: 100, expecting: snapshot)
      XCTAssertEqual(creation.commandID, 2)
      XCTAssertEqual(activation.commandID, 1)
      XCTAssertEqual(next.commandID, 3)
      let result = try client.execute(creation)
      XCTAssertTrue(result.succeeded)
      XCTAssertEqual(result.createdWebContentsID, 1000)
      XCTAssertEqual(fake.receivedCreation?.model, snapshot.modelRevision)
      XCTAssertEqual(fake.receivedCreation?.layout, snapshot.layoutRevision)
      XCTAssertEqual(fake.receivedCreation?.url, "https://example.test/🦊")
      XCTAssertEqual(fake.receivedCreation?.index, -1)
      XCTAssertEqual(fake.receivedCreation?.opener, -1)
      XCTAssertEqual(fake.receivedCreation?.group, -1)
      XCTAssertEqual(fake.receivedCreation?.flags, UInt32(ELECTRON_NATIVE_CREATE_ACTIVE))
    }
  }

  func testExplicitCreateOptionsStayIntactAndRequestOwnsItsBytes() async throws {
    try await MainActor.run {
      let fake = FakeBrowser()
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
      defer { try? client.close() }
      var options = NativeBrowserCreateOptions(url: "https://example.test/original", index: 7,
        openerWebContentsID: 100, nativeGroupID: 42, active: false, pinned: false, muted: true)
      let request = try client.creation(options, expecting: client.readSnapshot())
      options.url = "https://example.test/changed"
      let first = try client.execute(request)
      let replay = try client.execute(request)
      XCTAssertEqual(fake.receivedCreation?.url, "https://example.test/original")
      XCTAssertEqual(fake.receivedCreation?.index, 7)
      XCTAssertEqual(fake.receivedCreation?.opener, 100)
      XCTAssertEqual(fake.receivedCreation?.group, 42)
      XCTAssertEqual(fake.receivedCreation?.flags, UInt32(ELECTRON_NATIVE_CREATE_MUTED))
      XCTAssertEqual(fake.state.active_web_contents_id, 100)
      XCTAssertEqual(replay.createdWebContentsID, first.createdWebContentsID)
      XCTAssertTrue(replay.command.replayed)
      XCTAssertEqual(fake.createMutations, 1) // fake verifies wrapper replay, C++ test verifies gate
    }
  }

  func testValidationDoesNotConsumeIDOrCallTheEngine() async throws {
    try await MainActor.run {
      let fake = FakeBrowser()
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
      defer { try? client.close() }
      let snapshot = try client.readSnapshot()
      for options in [NativeBrowserCreateOptions(url: ""), .init(url: "about:blank\0x"),
                      .init(index: -1), .init(openerWebContentsID: 0), .init(nativeGroupID: 0),
                      .init(url: String(repeating: "x", count: Int(ELECTRON_NATIVE_BROWSER_MAX_URL_BYTES) + 1))] {
        XCTAssertThrowsError(try client.creation(options, expecting: snapshot))
      }
      XCTAssertEqual(fake.createCalls, 0)
      XCTAssertEqual(try client.creation(.init(), expecting: snapshot).commandID, 1)
    }
  }

  func testFailureAfterCommitPreservesIDAndStaleFailureDoesNotRetry() async throws {
    try await MainActor.run {
      let fake = FakeBrowser()
      let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.api)
      defer { try? client.close() }
      let snapshot = try client.readSnapshot()
      fake.createStatus = UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED)
      fake.committedCreateID = 888
      let committed = try client.execute(client.creation(.init(), expecting: snapshot))
      XCTAssertFalse(committed.succeeded)
      XCTAssertTrue(committed.command.changed)
      XCTAssertEqual(committed.createdWebContentsID, 888)
      XCTAssertNil(committed.command.snapshot)
      fake.createStatus = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION)
      fake.committedCreateID = nil
      let stale = try client.execute(client.creation(.init(), expecting: snapshot))
      XCTAssertNil(stale.createdWebContentsID)
      XCTAssertNotNil(stale.command.snapshot)
      XCTAssertEqual(fake.createCalls, 2)
      XCTAssertEqual(fake.createMutations, 1)
    }
  }

  func testCreateCannotCrossClientOrOutliveClosedHandle() async throws {
    try await MainActor.run {
      let first = FakeBrowser(), second = FakeBrowser()
      let a = try NativeBrowserClient(nativeContentView: first.nativeView, api: FakeBrowser.api)
      let b = try NativeBrowserClient(nativeContentView: second.nativeView, api: FakeBrowser.api)
      defer { try? a.close(); try? b.close() }
      let request = try a.creation(.init(), expecting: a.readSnapshot())
      XCTAssertThrowsError(try b.execute(request)) {
        XCTAssertEqual($0 as? NativeBrowserClientError, .wrongClient)
      }
      try a.close()
      XCTAssertThrowsError(try a.execute(request)) {
        XCTAssertEqual($0 as? NativeBrowserClientError, .closed)
      }
      XCTAssertEqual(first.createCalls, 0)
      XCTAssertEqual(second.createCalls, 0)
    }
  }
}
