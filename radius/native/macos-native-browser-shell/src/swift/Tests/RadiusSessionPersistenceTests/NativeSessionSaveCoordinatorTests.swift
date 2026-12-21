import CElectronNativeBrowser
import Darwin
import Foundation
import os
import XCTest
@testable import ElectronBrowser
@testable import RadiusSessionPersistence

@MainActor private final class SaveSource: NativeSessionSaveSource {
  var sessionProfileID = NativeBrowserSessionKey("profile")
  var sessionWindowID: NativeBrowserSessionKey
  var sessionOffTheRecord = false
  var version: UInt64 = 1, prepares = 0
  var current = true
  var ready = true
  var beforeReady: (() throws -> Void)?
  var beforePrepare: (() async throws -> Void)?
  init(_ window: String) { sessionWindowID = .init(window) }
  func isReadyForSessionSave() throws -> Bool {
    let action = beforeReady; beforeReady = nil; try action?(); return ready
  }
  func prepareSessionSave() async throws -> NativeSessionSaveValue {
    prepares += 1
    let version = version, before = beforePrepare; beforePrepare = nil
    let snapshot = NativeBrowserSnapshot(.init(model_revision:version,layout_revision:1,window_session_id:7,
      active_web_contents_id:10,tab_count:1,reserved:0),owner:UUID(),presentationRevision:1)
    var session = NativeBrowserRestorationSession(tabs:[.init(id:.init("tab-0"),url:"about:blank#\(version)")])
    session.activeTabId = .init("tab-0")
    let candidate = NativeSessionPersistenceCandidate(sourceSnapshot:snapshot,productRevision:version,profileID:sessionProfileID,
      windowID:sessionWindowID,retainedWebContentsIDs:[10],session:session,encodedSession:try session.encodeForPreparation(),acknowledgedWarnings:[])
    try await before?()
    return .init(candidate:candidate,windowState:nil,active:true)
  }
  func isSessionSaveCurrent(_ value: NativeSessionSaveValue) -> Bool { current && value.candidate.productRevision == version }
}

@MainActor private final class SaveClock {
  var time: Duration = .zero
  var waiters: [UUID:(Duration,CheckedContinuation<Void,any Error>)] = [:]
  var clock: NativeSessionSaveClock {
    .init(now:{self.time},sleep:{try await self.sleep($0)},timestamp:{12345})
  }
  func sleep(_ duration: Duration) async throws {
    let id = UUID()
    try await withTaskCancellationHandler {
      try Task.checkCancellation()
      try await withCheckedThrowingContinuation { waiters[id] = (time+duration,$0) }
    } onCancel: { Task { @MainActor in self.waiters.removeValue(forKey:id)?.1.resume(throwing:CancellationError()) } }
  }
  func advance(_ duration: Duration) {
    time += duration
    for (id,waiter) in waiters where waiter.0 <= time { waiters.removeValue(forKey:id); waiter.1.resume() }
  }
}

@MainActor private final class SaveGate {
  var continuation: CheckedContinuation<Void,Never>?
  func wait() async { await withCheckedContinuation { continuation = $0 } }
  func release() { let old = continuation; continuation = nil; old?.resume() }
}

private actor SaveStorage: NativeSessionSaveStorage {
  let store: NativeSessionProfileStore
  var reads = 0, writes = 0
  init(_ store: NativeSessionProfileStore) { self.store = store }
  func counts() -> (Int,Int) { (reads,writes) }
  func readSaveState() async throws -> NativeSessionSaveStoreState { reads += 1; return try await store.readSaveState() }
  func saveCandidate(_ candidate: NativeSessionPersistenceCandidate, replacing revision: NativeSessionStoreRevision,
              updatedAt: Double, windowState: NativeSessionStoredWindowState?, active: Bool) async throws -> NativeSessionSaveWriteResult {
    writes += 1
    return try await store.saveCandidate(candidate,replacing:revision,updatedAt:updatedAt,windowState:windowState,active:active)
  }
  func retireWindow(_ id: NativeBrowserSessionKey, replacing revision: NativeSessionStoreRevision) async throws -> NativeSessionSaveWriteResult {
    writes += 1; return try await store.retireWindow(id,replacing:revision)
  }
}

final class NativeSessionSaveCoordinatorTests: XCTestCase {
  private func root() throws -> URL {
    guard let raw = realpath(FileManager.default.temporaryDirectory.path,nil) else { throw NativeSessionStoreError.invalidPath }
    defer { free(raw) }
    let url = URL(fileURLWithPath:String(cString:raw),isDirectory:true).appendingPathComponent("radius-save-coordinator-test-"+UUID().uuidString,isDirectory:true)
    try FileManager.default.createDirectory(at:url,withIntermediateDirectories:false); return url
  }
  @MainActor private func setup(_ root: URL, hooks: NativeSessionStoreHooks = .init()) throws -> (NativeSessionSaveCoordinator,SaveStorage,SaveClock) {
    let store = try NativeSessionProfileStore(profileID:.init("profile"),directory:root,offTheRecord:false,hooks:hooks)
    let storage = SaveStorage(store), clock = SaveClock()
    return (NativeSessionSaveCoordinator(profileID:.init("profile"),storage:storage,debounce:.milliseconds(350),clock:clock.clock),storage,clock)
  }
  @MainActor private func settle() async { for _ in 0..<20 { await Task.yield() } }

  @MainActor func testPrivateWrongProfileAndDuplicateOwnersDoNotPerformIO() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,_) = try setup(root), privateSource = SaveSource("private")
    privateSource.sessionOffTheRecord = true
    XCTAssertThrowsError(try queue.register(privateSource)) { XCTAssertEqual($0 as? NativeSessionSaveError,.privateSession) }
    let foreign = SaveSource("foreign"); foreign.sessionProfileID = .init("other")
    XCTAssertThrowsError(try queue.register(foreign))
    _ = try queue.register(SaveSource("one")); XCTAssertThrowsError(try queue.register(SaveSource("one")))
    _ = try await queue.shutdown(flushing:false)
    let counts = await storage.counts(); XCTAssertEqual(counts.0,0); XCTAssertEqual(counts.1,0)
    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath:root.path),[])
  }

  @MainActor func testBurstUsesOneTrailingDebounceAndHasNoIdleWakeup() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,clock) = try setup(root), source = SaveSource("one"), saved = expectation(description:"saved")
    let registration = try queue.register(source)
    queue.onCompletion = { _ in saved.fulfill() }
    await settle(); clock.advance(.milliseconds(200))
    source.version = 2; try queue.invalidate(registration)
    await settle(); clock.advance(.milliseconds(349)); await settle()
    XCTAssertEqual(source.prepares,0)
    clock.advance(.milliseconds(1)); await fulfillment(of:[saved],timeout:5)
    await settle()
    let counts = await storage.counts(); XCTAssertEqual(counts.1,1)
    XCTAssertTrue(clock.waiters.isEmpty)
    let read = try await storage.store.read(); XCTAssertEqual(read.profile?.windows.first?.session.tabs.first?.url,"about:blank#2")
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testTwoWindowsShareSerializedCASRevisionAndOneInitialRead() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,_) = try setup(root)
    let one = try queue.register(SaveSource("one")), two = try queue.register(SaveSource("two"))
    let a = Task { try await queue.flush(one) }, b = Task { try await queue.flush(two) }
    let results = try await [a.value,b.value]
    XCTAssertTrue(results.allSatisfy {$0.receipt.durability == .confirmed})
    let counts = await storage.counts(); XCTAssertEqual(counts.0,1); XCTAssertEqual(counts.1,2)
    let read = try await storage.store.read(); XCTAssertEqual(Set(read.profile?.windows.map(\.id) ?? []),[.init("one"),.init("two")])
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testInvalidationDuringPreparationNeverWritesOldCandidate() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,_) = try setup(root), source = SaveSource("one"), gate = SaveGate(), reached = expectation(description:"capture")
    source.beforePrepare = { reached.fulfill(); await gate.wait() }
    let registration = try queue.register(source), flush = Task { try await queue.flush(registration) }
    await fulfillment(of:[reached],timeout:5)
    source.version = 2; try queue.invalidate(registration); gate.release()
    let result = try await flush.value
    XCTAssertEqual(result.sequence,2); XCTAssertEqual(source.prepares,2)
    let counts = await storage.counts(); XCTAssertEqual(counts.1,1)
    let read = try await storage.store.read(); XCTAssertEqual(read.profile?.windows.first?.session.tabs.first?.url,"about:blank#2")
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testCancellationBeforeFileCommitSavesOnlyNewestRequest() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let reached = expectation(description:"written"), release = DispatchSemaphore(value:0), first = OSAllocatedUnfairLock(initialState:true)
    let (queue,storage,_) = try setup(root,hooks:.init(reached:{ point in
      if point == .written, first.withLock({ value in let was = value; value = false; return was }) {
        reached.fulfill(); guard release.wait(timeout:.now()+5) == .success else { throw NativeSessionStoreError.busy }
      }
    }))
    let source = SaveSource("one"), registration = try queue.register(source)
    let flush = Task { try await queue.flush(registration) }
    await fulfillment(of:[reached],timeout:5)
    source.version = 2; try queue.invalidate(registration); release.signal()
    let result = try await flush.value
    XCTAssertEqual(result.sequence,2); XCTAssertEqual(result.receipt.durability,.confirmed)
    let counts = await storage.counts(); XCTAssertEqual(counts.1,2)
    let read = try await storage.store.read(); XCTAssertEqual(read.profile?.windows.first?.session.tabs.first?.url,"about:blank#2")
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testCancellationAfterCommitRetainsReceiptAndAdvancesSharedRevision() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let reached = expectation(description:"committed"), newest = expectation(description:"newest"), release = DispatchSemaphore(value:0)
    let first = OSAllocatedUnfairLock(initialState:true)
    let (queue,storage,_) = try setup(root,hooks:.init(reached:{ point in
      if point == .committed, first.withLock({ value in let was = value; value = false; return was }) {
        reached.fulfill(); guard release.wait(timeout:.now()+5) == .success else { throw NativeSessionStoreError.busy }
      }
    }))
    let source = SaveSource("one"), registration = try queue.register(source)
    var completions: [UInt64] = []
    queue.onCompletion = { value in completions.append(value.sequence); if value.sequence == 2 { newest.fulfill() } }
    let flush = Task { try await queue.flush(registration) }
    await fulfillment(of:[reached],timeout:5)
    source.version = 2; try queue.invalidate(registration); release.signal()
    let firstResult = try await flush.value; XCTAssertEqual(firstResult.sequence,1)
    await fulfillment(of:[newest],timeout:5)
    XCTAssertEqual(completions,[1,2]); XCTAssertNil(queue.storageFailure)
    let counts = await storage.counts(); XCTAssertEqual(counts.0,1); XCTAssertEqual(counts.1,2)
    let read = try await storage.store.read(); XCTAssertEqual(read.profile?.windows.first?.session.tabs.first?.url,"about:blank#2")
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testCancellingOneFlushWaiterDoesNotCancelSharedSave() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,_) = try setup(root), source = SaveSource("one"), gate = SaveGate(), reached = expectation(description:"capture")
    source.beforePrepare = { reached.fulfill(); await gate.wait() }
    let registration = try queue.register(source)
    let a = Task { try await queue.flush(registration) }, b = Task { try await queue.flush(registration) }
    await fulfillment(of:[reached],timeout:5); a.cancel(); await settle(); gate.release()
    do { _ = try await a.value; XCTFail() } catch { XCTAssertTrue(error is CancellationError) }
    let result = try await b.value; XCTAssertEqual(result.receipt.durability,.confirmed)
    let counts = await storage.counts(); XCTAssertEqual(counts.1,1)
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testUnconfirmedCommitReturnsReceiptAndHaltsFurtherWrites() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,clock) = try setup(root,hooks:.init(reached:{ if $0 == .committed { throw NativeSessionStoreError.io(operation:"injected",code:EIO) } }))
    let registration = try queue.register(SaveSource("one")), result = try await queue.flush(registration)
    guard case .unconfirmed = result.receipt.durability else { return XCTFail() }
    XCTAssertNotNil(queue.storageFailure)
    try queue.invalidate(registration); clock.advance(.seconds(1)); await settle()
    do { _ = try await queue.flush(registration); XCTFail() } catch {}
    let counts = await storage.counts(); XCTAssertEqual(counts.1,1)
    XCTAssertTrue(FileManager.default.fileExists(atPath:root.appendingPathComponent("BrowserTabSession.json").path))
    let drained = try await queue.shutdown(flushing:false); XCTAssertEqual(drained.count,1); XCTAssertEqual(queue.phase,.stopped)
  }

  @MainActor func testShutdownFlushDrainsEveryWindowBeforeReleasingRegistrations() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,clock) = try setup(root)
    let a = try queue.register(SaveSource("one")); _ = try queue.register(SaveSource("two"))
    let results = try await queue.shutdown(flushing:true)
    XCTAssertEqual(results.count,2); XCTAssertTrue(results.allSatisfy {$0.receipt.durability == .confirmed})
    XCTAssertEqual(queue.phase,.stopped)
    XCTAssertThrowsError(try queue.invalidate(a)); XCTAssertThrowsError(try queue.register(SaveSource("three")))
    await settle(); XCTAssertTrue(clock.waiters.isEmpty)
    let read = try await storage.store.read(); XCTAssertEqual(read.profile?.windows.count,2)
  }

  @MainActor func testPrivateTransitionAndStaleOwnerCannotAccessStorage() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,_) = try setup(root), source = SaveSource("one")
    let old = try queue.register(source); source.sessionOffTheRecord = true
    do { _ = try await queue.flush(old); XCTFail() } catch { XCTAssertEqual(error as? NativeSessionSaveError,.privateSession) }
    let counts = await storage.counts(); XCTAssertEqual(counts.0,0); XCTAssertEqual(counts.1,0)
    _ = try await queue.detach(old,flushing:false)
    _ = try queue.register(SaveSource("one"))
    do { _ = try await queue.flush(old); XCTFail() } catch { XCTAssertEqual(error as? NativeSessionSaveError,.foreignRegistration) }
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testRetirementSharesCASPreservesOtherWindowsAndUnlinksLastStore() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,_) = try setup(root)
    let a = try queue.register(SaveSource("one")), b = try queue.register(SaveSource("two"))
    _ = try await queue.flush(a); _ = try await queue.flush(b)
    let retired = try await queue.retire(a)
    XCTAssertEqual(retired.receipt.change,.removed); XCTAssertEqual(retired.receipt.durability,.confirmed)
    XCTAssertThrowsError(try queue.invalidate(a))
    let read = try await storage.store.read(); XCTAssertEqual(read.profile?.windows.map(\.id),[.init("two")])
    let last = try await queue.retire(b); XCTAssertEqual(last.receipt.change,.removed)
    XCTAssertFalse(FileManager.default.fileExists(atPath:root.appendingPathComponent("BrowserTabSession.json").path))
    _ = try queue.register(SaveSource("one"))
    do { _ = try await queue.flush(a); XCTFail() } catch { XCTAssertEqual(error as? NativeSessionSaveError,.foreignRegistration) }
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testRetirementOfNeverSavedWindowIsReadOnlyAndDoesNotCapture() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,_) = try setup(root), source = SaveSource("one")
    let registration = try queue.register(source), result = try await queue.retire(registration)
    XCTAssertEqual(result.receipt.change,.alreadyAbsent); XCTAssertEqual(result.receipt.durability,.unchanged)
    XCTAssertEqual(source.prepares,0)
    let counts = await storage.counts(); XCTAssertEqual(counts.1,0)
    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath:root.path),[])
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testCancelledRetirementWaiterStillReleasesAcceptedClosedWindow() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,_,_) = try setup(root)
    let registration = try queue.register(SaveSource("one")); _ = try await queue.flush(registration)
    let retired = expectation(description:"retired")
    queue.onCompletion = { result in if result.receipt.change == .removed { retired.fulfill() } }
    let task = Task {
      withUnsafeCurrentTask { $0?.cancel() }
      return try await queue.retire(registration)
    }
    do { _ = try await task.value; XCTFail() } catch { XCTAssertTrue(error is CancellationError) }
    await fulfillment(of:[retired],timeout:5)
    XCTAssertFalse(FileManager.default.fileExists(atPath:root.appendingPathComponent("BrowserTabSession.json").path))
    _ = try queue.register(SaveSource("one"))
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testExternalWriterConflictHaltsWithoutAutomaticReadAndOverwrite() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,clock) = try setup(root), source = SaveSource("one"), gate = SaveGate(), reached = expectation(description:"capture")
    source.beforePrepare = { reached.fulfill(); await gate.wait() }
    let registration = try queue.register(source), pending = Task { try await queue.flush(registration) }
    await fulfillment(of:[reached],timeout:5)
    let external = try NativeSessionProfileStore(profileID:.init("profile"),directory:root,offTheRecord:false)
    let prior = try await external.read(), value = try await SaveSource("external").prepareSessionSave()
    _ = try await external.upsert(value.candidate,replacing:prior.revision,updatedAt:2,windowState:nil,active:true)
    gate.release()
    do { _ = try await pending.value; XCTFail() } catch { XCTAssertEqual(error as? NativeSessionStoreError,.staleRead) }
    XCTAssertNotNil(queue.storageFailure)
    try queue.invalidate(registration); clock.advance(.seconds(2)); await settle()
    let counts = await storage.counts(); XCTAssertEqual(counts.0,1); XCTAssertEqual(counts.1,1)
    let read = try await external.read(); XCTAssertEqual(read.profile?.windows.map(\.id),[.init("external")])
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testDiscardShutdownCancelsCaptureAndNeverStartsAnotherQueuedWindow() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,_) = try setup(root), a = SaveSource("one"), b = SaveSource("two"), gate = SaveGate(), reached = expectation(description:"capture")
    a.beforePrepare = { reached.fulfill(); await gate.wait() }
    let registration = try queue.register(a); _ = try queue.register(b)
    let pending = Task { try await queue.flush(registration) }
    await fulfillment(of:[reached],timeout:5)
    let shutdown = Task { try await queue.shutdown(flushing:false) }
    await settle(); XCTAssertEqual(queue.phase,.stopping); gate.release()
    _ = try await shutdown.value
    do { _ = try await pending.value; XCTFail() } catch { XCTAssertEqual(error as? NativeSessionSaveError,.stopped) }
    XCTAssertEqual(queue.phase,.stopped); XCTAssertEqual(b.prepares,0)
    let counts = await storage.counts(); XCTAssertEqual(counts.1,0)
    XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath:root.path),[])
  }

  @MainActor func testSourceFailureDoesNotBlockAnotherWindowAndExplicitFlushCanRetry() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,_) = try setup(root), source = SaveSource("one")
    source.current = false
    let a = try queue.register(source), b = try queue.register(SaveSource("two"))
    do { _ = try await queue.flush(a); XCTFail() } catch { XCTAssertEqual(error as? NativeSessionSaveError,.sourceNotCurrent) }
    XCTAssertNil(queue.storageFailure)
    _ = try await queue.flush(b)
    source.current = true
    let retried = try await queue.flush(a); XCTAssertEqual(retried.receipt.durability,.confirmed)
    let read = try await storage.store.read(); XCTAssertEqual(read.profile?.windows.count,2)
    XCTAssertEqual(source.prepares,2)
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testUnreadyNativeSourceParksWithoutTimerOrIOUntilInvalidated() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,clock) = try setup(root), source = SaveSource("one"); source.ready = false
    let registration = try queue.register(source), pending = Task { try await queue.flush(registration) }
    await settle()
    let counts = await storage.counts(); XCTAssertEqual(counts.0,0); XCTAssertEqual(counts.1,0)
    XCTAssertTrue(clock.waiters.isEmpty); XCTAssertEqual(source.prepares,0)
    source.ready = true; try queue.invalidate(registration)
    let result = try await pending.value; XCTAssertEqual(result.receipt.durability,.confirmed)
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testReentrantReadinessInvalidationCannotStartDuplicateWork() async throws {
    let root = try root(); defer { try? FileManager.default.removeItem(at:root) }
    let (queue,storage,_) = try setup(root), source = SaveSource("one")
    let registration = try queue.register(source)
    source.beforeReady = { source.version = 2; try queue.invalidate(registration) }
    let result = try await queue.flush(registration)
    XCTAssertEqual(result.sequence,2); XCTAssertEqual(source.prepares,1)
    let counts = await storage.counts(); XCTAssertEqual(counts.0,1); XCTAssertEqual(counts.1,1)
    _ = try await queue.shutdown(flushing:false)
  }
}
