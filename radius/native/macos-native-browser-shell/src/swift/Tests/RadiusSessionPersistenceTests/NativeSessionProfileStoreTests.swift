import CElectronNativeBrowser
import Darwin
import Foundation
import XCTest
@testable import ElectronBrowser
@testable import RadiusSessionPersistence

private func storeCandidate(window: String = "window-a", profile: String = "profile", empty: Bool = false) throws -> NativeSessionPersistenceCandidate {
  let state = NativeBrowserSnapshot(.init(model_revision:11,layout_revision:2,window_session_id:7,
    active_web_contents_id:empty ? -1 : 10,tab_count:empty ? 0 : 1,reserved:0),owner:UUID(),presentationRevision:13)
  var session = NativeBrowserRestorationSession(tabs:empty ? [] : [.init(id:.init("tab-0"),url:"https://example.test/"+window)])
  if !empty {
    session.activeTabId = .init("tab-0")
    session.tabs[0].title = "Stored title"
    session.tabs[0].metadataJSON = #"{"é":1,"e\u0301":2,"large":900719925474099312345,"opaque":null}"#
    session.tabs[0].navigationHistory = .init(entries:[.init(url:"about:blank#old"),.init(url:session.tabs[0].url)],activeIndex:1)
  }
  return .init(sourceSnapshot:state,productRevision:17,profileID:.init(profile),windowID:.init(window),
    retainedWebContentsIDs:empty ? [] : [10],session:session,encodedSession:try session.encodeForPreparation(),acknowledgedWarnings:[])
}

final class NativeSessionProfileStoreTests: XCTestCase {
  private func root() throws -> URL {
    // Foundation deliberately preserves /var here; use the actual POSIX path
    // so production's every-component O_NOFOLLOW policy remains exercised.
    guard let resolved = realpath(FileManager.default.temporaryDirectory.path,nil) else { throw NativeSessionStoreError.invalidPath }
    defer { free(resolved) }
    let directory = URL(fileURLWithPath:String(cString:resolved),isDirectory:true)
      .appendingPathComponent("radius-native-store-test-"+UUID().uuidString,isDirectory:true)
    try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:false)
    return directory
  }
  private func store(_ root: URL, hooks: NativeSessionStoreHooks = .init()) throws -> NativeSessionProfileStore {
    try .init(profileID:.init("profile"),directory:root,offTheRecord:false,hooks:hooks)
  }
  private func path(_ root: URL) -> URL { root.appendingPathComponent("BrowserTabSession.json") }
  private func write(_ store: NativeSessionProfileStore, _ value: NativeSessionPersistenceCandidate,
                     _ read: NativeSessionStoreRead, time: Double = 10, active: Bool = true) async throws -> NativeSessionStoreReceipt {
    try await store.upsert(value,replacing:read.revision,updatedAt:time,windowState:nil,active:active)
  }
  private func noTemporaries(_ root: URL) throws {
    XCTAssertFalse(try FileManager.default.contentsOfDirectory(atPath:root.path).contains(where: {$0.hasSuffix(".tmp")}))
  }

  func testMissingReadAndPrivateConfigurationPerformNoWrites() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let store = try store(root), initial = try await store.read()
    XCTAssertNil(initial.profile); XCTAssertNil(initial.revision.digest)
    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath:root.path),[])
    XCTAssertThrowsError(try NativeSessionProfileStore(profileID:.init("p"),directory:root,offTheRecord:true)) {
      XCTAssertEqual($0 as? NativeSessionStoreError,.privateSession)
    }
    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath:root.path),[])
  }

  func testAtomicVersionThreeWriteAndReadbackPreserveOpaqueMetadataAndHistory() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let store = try store(root), initial = try await store.read(), candidate = try storeCandidate()
    let bounds = NativeSessionStoredWindowState(bounds:.init(x:-50,y:20,width:1200,height:800),fullscreen:true)
    let receipt = try await store.upsert(candidate,replacing:initial.revision,updatedAt:10,windowState:bounds,active:true)
    XCTAssertEqual(receipt.change,.upserted); XCTAssertEqual(receipt.durability,.confirmed)
    let read = try await store.read(), window = try XCTUnwrap(read.profile?.windows.first)
    XCTAssertEqual(read.revision,receipt.read.revision)
    XCTAssertEqual(window.session.tabs[0].metadataJSON,candidate.session.tabs[0].metadataJSON)
    XCTAssertEqual(window.session.tabs[0].navigationHistory?.activeIndex,1)
    XCTAssertEqual(window.session.tabs[0].restoreDisposition,.immediate)
    XCTAssertEqual(window.windowState,bounds)
    let bytes = try Data(contentsOf:path(root)), raw = String(decoding:bytes,as:UTF8.self)
    XCTAssertTrue(raw.contains("900719925474099312345")); XCTAssertFalse(raw.contains("metadataJSON"))
    let object = try XCTUnwrap(JSONSerialization.jsonObject(with:bytes) as? [String:Any])
    XCTAssertEqual(object["version"] as? Int,3); XCTAssertNotNil(object["windows"]); XCTAssertNil(object["schemaVersion"])
    let attributes = try FileManager.default.attributesOfItem(atPath:path(root).path)
    XCTAssertEqual((attributes[.posixPermissions] as? NSNumber)?.intValue,0o600)
    try noTemporaries(root)
  }

  func testMultiwindowMergePreservesUnknownTokensAndActiveStartupOrder() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let untouched = #"{"id":"window-b","updatedAt":5,"tabs":[{"id":"b","url":"about:blank#b","metadata":{"untouched":900719925474099312345}}],"groups":[],"activeTabId":"b","unknown":"keep"}"#
    let first = #"{"id":"window-a","updatedAt":1,"tabs":[{"id":"a","url":"about:blank#a"}],"groups":[],"activeTabId":"a","future":900719925474099312345}"#
    let raw = #"{"version":3,"future":900719925474099312345,"windows":["#+first+","+untouched+#"],"lastActiveWindowId":"window-b"}"#
    try Data(raw.utf8).write(to:path(root))
    let store = try store(root), before = try await store.read()
    let saved = try await write(store,storeCandidate(),before,time:20,active:false)
    XCTAssertEqual(saved.read.profile?.lastActiveWindowID,.init("window-b"))
    XCTAssertEqual(saved.read.profile?.startupWindows.map(\.id),[.init("window-a"),.init("window-b")])
    let after = try String(contentsOf:path(root),encoding:.utf8)
    XCTAssertTrue(after.contains(untouched))
    XCTAssertTrue(after.contains(#""future":900719925474099312345"#))
    XCTAssertEqual(saved.read.profile?.windows.map(\.id),[.init("window-a"),.init("window-b")])
  }

  func testCASRejectsConcurrentWriteAndTokensFromAnotherStore() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let a = try store(root), b = try store(root), beforeA = try await a.read(), beforeB = try await b.read()
    _ = try await write(a,storeCandidate(),beforeA)
    do { _ = try await write(b,storeCandidate(window:"window-b"),beforeB); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionStoreError,.staleRead) }
    do { _ = try await write(a,storeCandidate(),beforeB); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionStoreError,.wrongStore) }
    let fresh = try await a.read()
    do { _ = try await write(a,storeCandidate(profile:"other"),fresh); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionStoreError,.wrongProfile) }
    let final = try await b.read(); XCTAssertEqual(final.profile?.windows.count,1)
  }

  func testInvalidOrUnknownExistingDocumentIsNeverTreatedAsMissing() async throws {
    for raw in ["{", #"{"version":4,"windows":[]}"#, #"{"version":3,"windows":[],"windows":[]}"#,
                #"{"version":3,"windows":[{"id":"a","updatedAt":1,"tabs":[{"id":"t","url":"about:blank"}],"activeTabId":"missing"}]}"#] {
      let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
      let store = try store(root), before = try await store.read()
      try Data(raw.utf8).write(to:path(root))
      do { _ = try await store.read(); XCTFail(raw) } catch {}
      do { _ = try await write(store,storeCandidate(),before); XCTFail(raw) }
      catch { XCTAssertEqual(error as? NativeSessionStoreError,.staleRead) }
      XCTAssertEqual(try String(contentsOf:path(root),encoding:.utf8),raw)
    }
  }

  func testSymlinkHardlinkAndFIFOAreRejectedWithoutFollowingThem() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let target = root.appendingPathComponent("synthetic-target")
    try Data("synthetic-private".utf8).write(to:target)
    let store = try store(root)
    try FileManager.default.createSymbolicLink(at:path(root),withDestinationURL:target)
    do { _ = try await store.read(); XCTFail() } catch {}
    try FileManager.default.removeItem(at:path(root))
    XCTAssertEqual(link(target.path,path(root).path),0)
    do { _ = try await store.read(); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionStoreError,.unsafeFile) }
    try FileManager.default.removeItem(at:path(root))
    XCTAssertEqual(mkfifo(path(root).path,mode_t(0o600)),0)
    do { _ = try await store.read(); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionStoreError,.unsafeFile) }
    XCTAssertEqual(try String(contentsOf:target,encoding:.utf8),"synthetic-private")
  }

  func testFailureBeforeCommitRetainsOldBytesAndCleansOnlyOwnedTemporary() async throws {
    for point: NativeSessionStorePoint in [.temporaryCreated,.written,.fileSynchronized,.beforeCommit] {
      let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
      let seed = try store(root), initial = try await seed.read()
      _ = try await write(seed,storeCandidate(),initial)
      let old = try Data(contentsOf:path(root)), sentinel = root.appendingPathComponent("someone-else.tmp")
      try Data("retained".utf8).write(to:sentinel)
      let failing = try store(root,hooks:.init(reached:{ if $0 == point { throw NativeSessionStoreError.io(operation:"injected",code:EIO) } }))
      let before = try await failing.read()
      do { _ = try await write(failing,storeCandidate(window:"window-b"),before); XCTFail() } catch {}
      XCTAssertEqual(try Data(contentsOf:path(root)),old)
      XCTAssertEqual(try String(contentsOf:sentinel,encoding:.utf8),"retained")
      XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath:root.path).filter {$0.hasSuffix(".tmp")},["someone-else.tmp"])
    }
  }

  func testFailureAfterRenameRetainsReceiptAndCannotReplayOldRevision() async throws {
    for point: NativeSessionStorePoint in [.committed,.directorySynchronized] {
      let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
      let store = try store(root,hooks:.init(reached:{ if $0 == point { throw NativeSessionStoreError.io(operation:"injected",code:EIO) } }))
      let before = try await store.read(), receipt = try await write(store,storeCandidate(),before)
      XCTAssertEqual(receipt.change,.upserted)
      guard case .unconfirmed = receipt.durability else { return XCTFail("lost post-commit failure") }
      XCTAssertEqual(receipt.read.profile?.windows.count,1)
      do { _ = try await write(store,storeCandidate(),before); XCTFail() }
      catch { XCTAssertEqual(error as? NativeSessionStoreError,.staleRead) }
      let after = try await store.read(); XCTAssertEqual(after.revision,receipt.read.revision)
      try noTemporaries(root)
    }
  }

  func testCancellationBeforeRenameDoesNotCommit() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let reached = expectation(description:"written"), release = DispatchSemaphore(value:0)
    let store = try store(root,hooks:.init(reached:{ point in
      if point == .written { reached.fulfill(); guard release.wait(timeout:.now()+5) == .success else { throw NativeSessionStoreError.busy } }
    }))
    let before = try await store.read(), candidate = try storeCandidate()
    let task = Task { try await store.upsert(candidate,replacing:before.revision,updatedAt:1,windowState:nil,active:true) }
    await fulfillment(of:[reached],timeout:5); task.cancel(); release.signal()
    do { _ = try await task.value; XCTFail() } catch { XCTAssertTrue(error is CancellationError) }
    XCTAssertFalse(FileManager.default.fileExists(atPath:path(root).path)); try noTemporaries(root)
  }

  func testCancellationAfterRenameStillDeliversCommittedReceipt() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let reached = expectation(description:"committed"), release = DispatchSemaphore(value:0)
    let store = try store(root,hooks:.init(reached:{ point in
      if point == .committed { reached.fulfill(); guard release.wait(timeout:.now()+5) == .success else { throw NativeSessionStoreError.busy } }
    }))
    let before = try await store.read(), candidate = try storeCandidate()
    let task = Task { try await store.upsert(candidate,replacing:before.revision,updatedAt:1,windowState:nil,active:true) }
    await fulfillment(of:[reached],timeout:5); task.cancel(); release.signal()
    let receipt = try await task.value
    XCTAssertEqual(receipt.durability,.confirmed); XCTAssertEqual(receipt.read.profile?.windows.count,1)
    XCTAssertTrue(FileManager.default.fileExists(atPath:path(root).path))
  }

  func testCooperatingWriterLockReturnsBusyWithoutBlockingSecondQueue() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let reached = expectation(description:"locked"), release = DispatchSemaphore(value:0)
    let a = try store(root,hooks:.init(reached:{ point in
      if point == .locked { reached.fulfill(); guard release.wait(timeout:.now()+5) == .success else { throw NativeSessionStoreError.busy } }
    })), b = try store(root)
    let beforeA = try await a.read(), beforeB = try await b.read(), candidate = try storeCandidate()
    let task = Task { try await a.upsert(candidate,replacing:beforeA.revision,updatedAt:1,windowState:nil,active:true) }
    await fulfillment(of:[reached],timeout:5)
    do { _ = try await write(b,candidate,beforeB); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionStoreError,.busy) }
    release.signal(); _ = try await task.value
  }

  func testEmptyAutosaveDoesNotEraseAndExplicitLastWindowRemovalUnlinks() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let store = try store(root), initial = try await store.read()
    let first = try await write(store,storeCandidate(),initial)
    let empty = try await write(store,storeCandidate(empty:true),first.read)
    XCTAssertEqual(empty.change,.skippedEmpty); XCTAssertEqual(empty.read.revision,first.read.revision)
    let second = try await write(store,storeCandidate(window:"window-b"),empty.read,time:20)
    let removed = try await store.removeWindow(.init("window-b"),replacing:second.read.revision)
    XCTAssertEqual(removed.durability,.confirmed)
    XCTAssertEqual(removed.read.profile?.lastActiveWindowID,.init("window-a"))
    let last = try await store.removeWindow(.init("window-a"),replacing:removed.read.revision)
    XCTAssertEqual(last.durability,.confirmed); XCTAssertNil(last.read.profile)
    XCTAssertFalse(FileManager.default.fileExists(atPath:path(root).path))
    XCTAssertTrue(FileManager.default.fileExists(atPath:root.appendingPathComponent(".BrowserTabSession.native.lock").path))
  }

  func testObservedNoncooperatingWriteBeforeCommitIsNotOverwritten() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let target = path(root), external = Data("external-writer-owned-by-test".utf8)
    let store = try store(root,hooks:.init(reached:{ if $0 == .beforeCommit { try external.write(to:target,options:.atomic) } }))
    let before = try await store.read()
    do { _ = try await write(store,storeCandidate(),before); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionStoreError,.staleRead) }
    XCTAssertEqual(try Data(contentsOf:target),external); try noTemporaries(root)
  }

  func testDirectoryReplacementRevokesWriteToOriginalLocation() async throws {
    let parent = try root(); defer { try? FileManager.default.removeItem(at:parent) }
    let root = parent.appendingPathComponent("profile"), moved = parent.appendingPathComponent("moved")
    try FileManager.default.createDirectory(at:root,withIntermediateDirectories:false)
    let store = try store(root,hooks:.init(reached:{ if $0 == .beforeCommit {
      try FileManager.default.moveItem(at:root,to:moved)
      try FileManager.default.createDirectory(at:root,withIntermediateDirectories:false)
    }}))
    let before = try await store.read()
    do { _ = try await write(store,storeCandidate(),before); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionStoreError,.staleRead) }
    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath:root.path),[]); try noTemporaries(moved)
  }

  func testAbsentRevisionDoesNotAuthorizeReplacementDirectory() async throws {
    let parent = try root(); defer { try? FileManager.default.removeItem(at:parent) }
    let root = parent.appendingPathComponent("profile"), moved = parent.appendingPathComponent("moved")
    try FileManager.default.createDirectory(at:root,withIntermediateDirectories:false)
    let store = try store(root), before = try await store.read()
    try FileManager.default.moveItem(at:root,to:moved)
    try FileManager.default.createDirectory(at:root,withIntermediateDirectories:false)
    do { _ = try await write(store,storeCandidate(),before); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionStoreError,.staleRead) }
    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath:root.path),[])
  }

  func testPostCommitDirectoryReplacementReturnsUnconfirmedReceipt() async throws {
    let parent = try root(); defer { try? FileManager.default.removeItem(at:parent) }
    let root = parent.appendingPathComponent("profile"), moved = parent.appendingPathComponent("moved")
    try FileManager.default.createDirectory(at:root,withIntermediateDirectories:false)
    let store = try store(root,hooks:.init(reached:{ if $0 == .committed {
      try FileManager.default.moveItem(at:root,to:moved)
      try FileManager.default.createDirectory(at:root,withIntermediateDirectories:false)
    }}))
    let before = try await store.read(), receipt = try await write(store,storeCandidate(),before)
    XCTAssertEqual(receipt.durability,.unconfirmed(.staleRead))
    XCTAssertEqual(receipt.read.profile?.windows.count,1)
    XCTAssertTrue(FileManager.default.fileExists(atPath:path(moved).path))
    do { _ = try await write(store,storeCandidate(),receipt.read); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionStoreError,.staleRead) }
  }
}
