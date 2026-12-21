import AppKit
import CElectronNativeBrowser
import Darwin
import XCTest
@testable import RadiusBrowserBridge
@testable import RadiusBrowserWindow
@testable import RadiusSessionPersistence

@MainActor private final class FakeNativeSessionProductSource: NativeSessionObservedProductSource {
  var privateMode = false, checks = 0, snapshots = 0
  var failCheck: Int?
  var revision: UInt64 = 1
  let sessionProfileID = NativeBrowserSessionKey("test-profile"), sessionWindowID = NativeBrowserSessionKey("test-window")
  var sessionOffTheRecord: Bool { privateMode }
  var sessionWindowState: NativeSessionStoredWindowState?
  var sessionWindowIsActive = true
  var listeners: [UUID: @MainActor () -> Void] = [:]
  func changed() { revision += 1; for changed in Array(listeners.values) { changed() } }
  func observeSessionProductChanges(_ changed: @escaping @MainActor () -> Void) -> NativeSessionProductSubscription {
    let id = UUID(); listeners[id] = changed
    return .init(cancel:{ [weak self] in self?.listeners.removeValue(forKey:id) })
  }
  func sessionProductSnapshot(for engine:NativeBrowserSnapshot) throws -> NativeSessionProductSnapshot {
    snapshots += 1
    return .init(engineSnapshot:engine,revision:revision,profileID:.init("test-profile"),windowID:.init("test-window"),
      offTheRecord:privateMode,tabs:[.init(webContentsID:100,ownership:.user),.init(webContentsID:101,ownership:.user)],groups:[])
  }
  func isCurrent(_ snapshot:NativeSessionProductSnapshot) -> Bool {
    checks += 1; return snapshot.revision == revision && checks != failCheck
  }
  func policy() throws -> NativeSessionSurfacePolicy {
    var root = URL(fileURLWithPath:#filePath).deletingLastPathComponent()
    while root.lastPathComponent != "radius" && root.path != "/" { root.deleteLastPathComponent() }
    guard root.lastPathComponent == "radius" else { throw NativeSessionPersistenceError.invalidSurfaceManifest }
    return try .init(manifestData:Data(contentsOf:root.appendingPathComponent("src/shared/radius-core-surfaces/surfaces.json")))
  }
}

// Transport/ownership/observation tests, not an alternate browser model. Real
// tab/navigation semantics are verified separately against the linked engine.
final class NativeBrowserWindowTests: XCTestCase {
  @MainActor func testSDKObservationAttachmentResizeAndTeardown() async throws {
    let engine = fake()
    let client = try NativeBrowserClient(nativeContentView: engine.nativeView, api: api)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 401, height: 301),
                          styleMask: .borderless, backing: .buffered, defer: false)
    let root = try XCTUnwrap(window.contentView)
    let view = NSView(frame: NSRect(x: 5, y: 6, width: 300, height: 200))
    root.addSubview(view)
    let browser = BrowserSession(client: client, root: root) { XCTFail(String(describing: $0)) }
    var snapshots = 0
    let cancel = browser.tabs.observe { _ in snapshots += 1 }
    XCTAssertThrowsError(try browser.viewport.attach(to: NSView()))
    try browser.viewport.attach(to: view)
    try await until { snapshots == 1 }
    XCTAssertEqual(engine.viewports.received.first?.width, 300)
    XCTAssertEqual(engine.viewports.received.first?.y, 95)
    view.setFrameSize(NSSize(width: 301, height: 200))
    XCTAssertEqual(engine.viewports.received.first?.width, 301)
    cancel()
    try browser.viewport.detach()
    XCTAssertTrue(engine.viewports.received.isEmpty)
    let count = engine.viewports.presentations
    view.setFrameSize(NSSize(width: 302, height: 200))
    XCTAssertEqual(engine.viewports.presentations, count)
    try await browser.shutdown()
  }

  private enum Deadline: Error { case exceeded }

  @MainActor private func until(_ condition: () -> Bool) async throws {
    let deadline = ContinuousClock.now.advanced(by: .seconds(3))
    while !condition() {
      guard ContinuousClock.now < deadline else { throw Deadline.exceeded }
      try await Task.sleep(for: .milliseconds(1))
    }
  }

  private func fake() -> FakeBrowser {
    let fake = FakeBrowser()
    fake.state.tab_count = 2
    fake.mutateCatalog = { [unowned fake] catalog in
      catalog.view.pointee.state = fake.state
      catalog.view.pointee.presentation_revision = fake.presentationRevision
      catalog.tabs.pointee.flags &= ~UInt32(ELECTRON_NATIVE_TAB_ACTIVE)
      catalog.tabs.advanced(by: 1).pointee.flags &= ~UInt32(ELECTRON_NATIVE_TAB_ACTIVE)
      let index = fake.state.active_web_contents_id == 100 ? 0 : 1
      catalog.tabs.advanced(by: index).pointee.flags |= UInt32(ELECTRON_NATIVE_TAB_ACTIVE)
    }
    fake.navigation.mutate = { [unowned fake] navigation in
      navigation.view.pointee.window_presentation_revision = fake.presentationRevision
    }
    return fake
  }

  private var api: ElectronNativeBrowserAPIv1 {
    var table = FakeBrowser.navigationCommandAPI
    let viewport = FakeBrowser.viewportAPI
    table.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_VIEWPORTS | ELECTRON_NATIVE_BROWSER_CAP_VIEWPORT_BLUR)
    table.acquire_viewports = viewport.acquire_viewports
    table.read_viewport_state = viewport.read_viewport_state
    table.read_viewport = viewport.read_viewport
    table.present_viewports = viewport.present_viewports
    table.focus_viewport = viewport.focus_viewport
    table.blur_viewport = FakeBrowser.blurAPI.blur_viewport
    return FakeBrowser.addingLayout(table)
  }

  @MainActor private func session(_ fake: FakeBrowser) throws -> NativeBrowserWindowSession {
    try NativeBrowserWindowSession(client: NativeBrowserClient(nativeContentView: fake.nativeView, api: api),
      confirmClose: { _ in false }, resolveNavigation: { _ in .cancel },
      onDecisionCompletion: { _ in }, onDecisionFailure: { _, _ in })
  }

  private func persistenceRoot() throws -> URL {
    guard let raw = realpath(FileManager.default.temporaryDirectory.path,nil) else { throw NativeSessionStoreError.invalidPath }
    defer { free(raw) }
    let root = URL(fileURLWithPath:String(cString:raw),isDirectory:true).appendingPathComponent("radius-window-save-test-"+UUID().uuidString,isDirectory:true)
    try FileManager.default.createDirectory(at:root,withIntermediateDirectories:false); return root
  }

  @MainActor private func persistentSession(_ root: URL, hooks: NativeSessionStoreHooks = .init(),
      start: Bool = true, onFailure: @escaping @Sendable @MainActor (any Error) -> Void = {_ in}) async throws ->
    (FakeBrowser,NativeBrowserWindowSession,FakeNativeSessionProductSource,NativeSessionSaveCoordinator,NativeSessionProfileStore) {
    let fake = fake(); fake.sessionCapture.revision = fake.presentationRevision
    fake.sessionCapture.session.layout = .init(slots:[
      .init(id:.init("s0"),root:.leaf(id:.init("c0"),tabId:.init("tab-0"))),
      .init(id:.init("s1"),root:.leaf(id:.init("c1"),tabId:.init("tab-1")))])
    let window = try NativeBrowserWindowSession(client:NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.addingSessionCapture(api)),
      confirmClose:{_ in false},resolveNavigation:{_ in .cancel},onDecisionCompletion:{_ in},onDecisionFailure:{_,_ in})
    let product = FakeNativeSessionProductSource()
    let store = try NativeSessionProfileStore(profileID:product.sessionProfileID,directory:root,offTheRecord:false,hooks:hooks)
    let coordinator = NativeSessionSaveCoordinator(profileID:product.sessionProfileID,store:store)
    try window.configurePersistence(coordinator:coordinator,productSource:product,surfacePolicy:product.policy(),onFailure:onFailure)
    if start { try window.start(); try await until { window.observation != nil } }
    return (fake,window,product,coordinator,store)
  }

  @MainActor func testNativePersistenceJoinsFileStoreAndObservesProductWithoutReplacingWindowObserver() async throws {
    let root = try persistenceRoot(); defer { try? FileManager.default.removeItem(at:root) }
    let (fake,window,product,queue,store) = try await persistentSession(root)
    var observations = 0; window.onObservation = { if case .success = $0 { observations += 1 } }
    let first = try await window.flushPersistence()
    XCTAssertEqual(first.receipt.durability,.confirmed); XCTAssertEqual(product.listeners.count,1)
    product.sessionWindowState = .init(bounds:.init(x:1,y:2,width:900,height:700)); product.changed()
    let second = try await window.flushPersistence(); XCTAssertGreaterThan(second.sequence,first.sequence)
    fake.state.model_revision += 1; fake.notify()
    try await until { observations > 0 }
    _ = try await window.flushPersistence()
    let read = try await store.read()
    XCTAssertEqual(read.profile?.windows.first?.windowState,product.sessionWindowState)
    XCTAssertEqual(read.profile?.windows.first?.session.tabs.count,2)
    XCTAssertEqual(fake.createCalls,0); XCTAssertEqual(fake.activations,0)
    try await window.shutdown(); XCTAssertTrue(product.listeners.isEmpty); XCTAssertEqual(fake.closed,1)
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testNativePersistenceShutdownBlocksCommandsAndCommitsBeforeClientClose() async throws {
    let root = try persistenceRoot(); defer { try? FileManager.default.removeItem(at:root) }
    let reached = expectation(description:"written"), release = DispatchSemaphore(value:0)
    let (fake,window,product,queue,store) = try await persistentSession(root,hooks:.init(reached:{ if $0 == .written {
      reached.fulfill(); guard release.wait(timeout:.now()+5) == .success else { throw NativeSessionStoreError.busy }
    }}))
    let shown = try XCTUnwrap(window.observation), shutdown = Task { try await window.shutdown() }
    await fulfillment(of:[reached],timeout:5)
    XCTAssertEqual(window.phase,.flushing); XCTAssertEqual(fake.closed,0)
    XCTAssertThrowsError(try window.activate(101,from:shown))
    release.signal(); try await shutdown.value
    XCTAssertEqual(window.phase,.stopped); XCTAssertEqual(fake.closed,1); XCTAssertTrue(product.listeners.isEmpty)
    XCTAssertEqual(window.lastPersistenceCompletion?.receipt.durability,.confirmed)
    let read = try await store.read(); XCTAssertEqual(read.profile?.windows.count,1)
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testNativePersistenceUnconfirmedShutdownRetainsClientAndReceiptUntilExplicitDiscard() async throws {
    let root = try persistenceRoot(); defer { try? FileManager.default.removeItem(at:root) }
    let (fake,window,product,queue,store) = try await persistentSession(root,hooks:.init(reached:{ if $0 == .committed {
      throw NativeSessionStoreError.io(operation:"injected",code:EIO)
    }}))
    do { try await window.shutdown(); XCTFail() }
    catch { XCTAssertEqual(error as? NativeBrowserWindowSessionError,.persistenceCommitUnconfirmed(.io(operation:"injected",code:EIO))) }
    XCTAssertEqual(window.phase,.flushing); XCTAssertEqual(fake.closed,0)
    XCTAssertEqual(window.lastPersistenceCompletion?.receipt.durability,.unconfirmed(.io(operation:"injected",code:EIO)))
    XCTAssertEqual(product.listeners.count,1)
    let read = try await store.read(); XCTAssertEqual(read.profile?.windows.count,1)
    try await window.shutdown(persistence:.discardPending)
    XCTAssertEqual(window.phase,.stopped); XCTAssertEqual(fake.closed,1); XCTAssertTrue(product.listeners.isEmpty)
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testNativePersistenceDiscardCanOverrideAnInProgressShutdownFlush() async throws {
    let root = try persistenceRoot(); defer { try? FileManager.default.removeItem(at:root) }
    let (fake,window,product,queue,_) = try await persistentSession(root)
    let reached = expectation(description:"capture"), release = DispatchSemaphore(value:0)
    fake.sessionCapture.onRead = { reached.fulfill(); XCTAssertEqual(release.wait(timeout:.now()+5),.success) }
    let original = Task { try await window.shutdown() }
    await fulfillment(of:[reached],timeout:5)
    let discard = Task { try await window.shutdown(persistence:.discardPending) }
    try await until { product.listeners.isEmpty }
    XCTAssertEqual(fake.closed,0)
    release.signal(); try await original.value; try await discard.value
    XCTAssertEqual(window.phase,.stopped); XCTAssertEqual(fake.closed,1)
    XCTAssertFalse(FileManager.default.fileExists(atPath:root.appendingPathComponent("BrowserTabSession.json").path))
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testNativePersistenceInvalidationParksUntilFreshObservationThenSavesNewCapture() async throws {
    let root = try persistenceRoot(); defer { try? FileManager.default.removeItem(at:root) }
    let (fake,window,_,queue,store) = try await persistentSession(root)
    let reached = expectation(description:"capture"), release = DispatchSemaphore(value:0)
    fake.sessionCapture.onRead = { reached.fulfill(); XCTAssertEqual(release.wait(timeout:.now()+5),.success) }
    let pending = Task { try await window.flushPersistence() }
    await fulfillment(of:[reached],timeout:5)
    fake.sessionCapture.onRead = nil
    fake.presentationRevision += 1; fake.sessionCapture.revision = fake.presentationRevision
    fake.state.model_revision += 1; fake.sessionCapture.session.tabs[0].title = "new native title"; fake.notify()
    release.signal()
    let result = try await pending.value; XCTAssertEqual(result.receipt.durability,.confirmed)
    let read = try await store.read(); XCTAssertEqual(read.profile?.windows.first?.session.tabs.first?.title,"new native title")
    XCTAssertNil(queue.storageFailure)
    try await window.shutdown(persistence:.discardPending); _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testNativePersistenceFatalWindowLossCancelsCaptureAndDrainsBeforeClose() async throws {
    let root = try persistenceRoot(); defer { try? FileManager.default.removeItem(at:root) }
    let (fake,window,product,queue,_) = try await persistentSession(root)
    let reached = expectation(description:"capture"), release = DispatchSemaphore(value:0)
    fake.sessionCapture.onRead = { reached.fulfill(); XCTAssertEqual(release.wait(timeout:.now()+5),.success) }
    let pending = Task { try await window.flushPersistence() }
    await fulfillment(of:[reached],timeout:5)
    fake.notify(UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED))
    XCTAssertEqual(window.phase,.stopping); XCTAssertTrue(product.listeners.isEmpty); XCTAssertEqual(fake.closed,0)
    release.signal()
    do { _ = try await pending.value; XCTFail() } catch {}
    try await until { window.phase == .stopped }
    XCTAssertEqual(fake.closed,1); XCTAssertNil(queue.storageFailure)
    XCTAssertFalse(FileManager.default.fileExists(atPath:root.appendingPathComponent("BrowserTabSession.json").path))
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testNativePersistenceAutosaveFailureReachesWindowHandlerWithoutClosingBrowser() async throws {
    let root = try persistenceRoot(); defer { try? FileManager.default.removeItem(at:root) }
    let failed = expectation(description:"autosave error"), expected = NativeSessionStoreError.io(operation:"injected",code:EIO)
    var errors: [NativeSessionStoreError] = []
    let (fake,window,_,queue,_) = try await persistentSession(root,hooks:.init(reached:{ if $0 == .written { throw expected } }),onFailure:{ error in
      if let error = error as? NativeSessionStoreError { errors.append(error) }; failed.fulfill()
    })
    await fulfillment(of:[failed],timeout:5)
    XCTAssertEqual(errors,[expected]); XCTAssertEqual(window.phase,.running); XCTAssertEqual(fake.closed,0)
    XCTAssertFalse(FileManager.default.fileExists(atPath:root.appendingPathComponent("BrowserTabSession.json").path))
    try await window.shutdown(persistence:.discardPending); _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testNativePersistenceNeverStartedWindowClosesWithoutReadingOrWritingSession() async throws {
    let root = try persistenceRoot(); defer { try? FileManager.default.removeItem(at:root) }
    let (fake,window,product,queue,_) = try await persistentSession(root,start:false)
    XCTAssertEqual(window.phase,.ready)
    try await window.shutdown()
    XCTAssertEqual(window.phase,.stopped); XCTAssertEqual(fake.closed,1); XCTAssertEqual(fake.sessionCapture.copies,0)
    XCTAssertTrue(product.listeners.isEmpty); XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath:root.path),[])
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testNativePersistenceAcceptedWindowRetirementRemovesSavedRecord() async throws {
    let root = try persistenceRoot(); defer { try? FileManager.default.removeItem(at:root) }
    let (fake,window,product,queue,store) = try await persistentSession(root)
    _ = try await window.flushPersistence()
    try await window.shutdown(persistence:.retireClosedWindow)
    XCTAssertEqual(window.lastPersistenceCompletion?.receipt.change,.removed)
    XCTAssertEqual(window.phase,.stopped); XCTAssertEqual(fake.closed,1); XCTAssertTrue(product.listeners.isEmpty)
    let read = try await store.read(); XCTAssertNil(read.profile)
    _ = try await queue.shutdown(flushing:false)
  }

  @MainActor func testRestorationInvalidatesWithoutProjectingPartialReceiptOrRetrying() async throws {
    let fake = fake(); var table = api
    let restore = FakeBrowser.restorationAPI
    table.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_RESTORE)
    table.prepare_restore = restore.prepare_restore; table.release_restore_plan = restore.release_restore_plan
    table.restore_window = restore.restore_window; table.restore_result_view = restore.restore_result_view
    table.release_restore_result = restore.release_restore_result
    let session = try NativeBrowserWindowSession(client: NativeBrowserClient(nativeContentView: fake.nativeView, api: table),
      confirmClose: { _ in false }, resolveNavigation: { _ in .cancel },
      onDecisionCompletion: { _ in }, onDecisionFailure: { _, _ in })
    try session.start(); try await until { session.observation != nil }
    let shown = try XCTUnwrap(session.observation), copies = fake.catalogCopies
    fake.restoration.status = UInt32(ELECTRON_NATIVE_BROWSER_MUTATION_FAILED)
    fake.restoration.ids = [701,0]
    let saved = NativeBrowserRestorationSession(tabs: [.init(id: .init("one"), url: "about:blank"), .init(id: .init("two"), url: "invalid url")])
    let result = try await session.restore(saved, from: shown)
    XCTAssertEqual(result.restoredIDs, [701,nil]); XCTAssertFalse(result.succeeded)
    try await until { fake.catalogCopies > copies && session.observation != nil }
    // A transport receipt deliberately differs from the authoritative catalog.
    // The window must re-observe, not install or repair these returned IDs.
    XCTAssertEqual(session.observation?.catalog.tabs.map(\.webContentsID), [100,101])
    XCTAssertEqual(fake.restoration.calls.count, 1); XCTAssertEqual(fake.createCalls, 0)
    XCTAssertEqual(fake.restoration.calls[0].model, shown.snapshot.modelRevision)
    try await session.shutdown()
    do { _ = try await session.restore(saved, from: shown); XCTFail("Stopped window restored") } catch {}
    XCTAssertEqual(fake.restoration.calls.count, 1)
  }

  @MainActor func testSessionCaptureRequiresShownOwnerAndAllRevisionsWithoutReplacingObservation() async throws {
    let fake = fake()
    fake.sessionCapture.revision = fake.presentationRevision
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView,
      api: FakeBrowser.addingSessionCapture(api))
    let session = try NativeBrowserWindowSession(client: client,
      confirmClose: { _ in false }, resolveNavigation: { _ in .cancel },
      onDecisionCompletion: { _ in }, onDecisionFailure: { _, _ in })
    try session.start(); try await until { session.observation != nil }
    let shown = try XCTUnwrap(session.observation), copies = fake.catalogCopies
    let captured = try await session.captureSession(from: shown)
    XCTAssertEqual(captured.snapshot, shown.snapshot)
    XCTAssertEqual(session.observation, shown)
    XCTAssertEqual(fake.catalogCopies, copies)
    // A stale model, layout or presentation cannot be joined to shown product
    // metadata, and rejection must not replace the window's observation.
    for field in 0..<3 {
      fake.sessionCapture.mutate = {
        if field == 0 { $0.state.model_revision += 1 }
        if field == 1 { $0.state.layout_revision += 1 }
        if field == 2 { $0.presentation_revision += 1 }
      }
      do { _ = try await session.captureSession(from: shown); XCTFail("mixed capture") }
      catch { XCTAssertEqual(error as? NativeBrowserClientError, .observationInvalidated) }
      XCTAssertEqual(session.observation, shown)
    }
    fake.sessionCapture.mutate = nil
    let foreignClient = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
    let foreign = try await foreignClient.readWindowObservation()
    do { _ = try await session.captureSession(from: foreign); XCTFail("foreign owner capture") }
    catch { XCTAssertEqual(error as? NativeBrowserClientError, .observationInvalidated) }
    try foreignClient.close()
    try await session.shutdown()
    let reads = fake.sessionCapture.copies
    do { _ = try await session.captureSession(from: shown); XCTFail("stopped capture") }
    catch {}
    XCTAssertEqual(fake.sessionCapture.copies, reads)
    XCTAssertEqual(fake.createCalls, 0)
  }

  @MainActor func testSessionCaptureCannotEscapeWindowShutdownDuringWorkerDecode() async throws {
    let fake = fake(); fake.sessionCapture.revision = fake.presentationRevision
    let entered = expectation(description: "capture worker entered")
    let released = expectation(description: "capture value released")
    let unblock = DispatchSemaphore(value: 0)
    fake.sessionCapture.onRead = {
      entered.fulfill()
      XCTAssertEqual(unblock.wait(timeout: .now() + 5), .success)
    }
    fake.sessionCapture.onRelease = { released.fulfill() }
    let session = try NativeBrowserWindowSession(client: NativeBrowserClient(nativeContentView: fake.nativeView,
      api: FakeBrowser.addingSessionCapture(api)), confirmClose: { _ in false },
      resolveNavigation: { _ in .cancel }, onDecisionCompletion: { _ in }, onDecisionFailure: { _, _ in })
    try session.start(); try await until { session.observation != nil }
    let shown = try XCTUnwrap(session.observation)
    let pending = Task { try await session.captureSession(from: shown) }
    await fulfillment(of: [entered], timeout: 3)
    try await session.shutdown()
    unblock.signal()
    do { _ = try await pending.value; XCTFail("shutdown capture delivered") }
    catch { XCTAssertEqual(error as? NativeBrowserClientError, .closed) }
    await fulfillment(of: [released], timeout: 3)
    XCTAssertNil(session.observation); XCTAssertEqual(fake.sessionCapture.copies, 1)
  }

  @MainActor func testProductPersistencePreparationFencesOwnerWithoutPublishingOrMutating() async throws {
    let fake = fake(); fake.sessionCapture.revision = fake.presentationRevision
    fake.sessionCapture.session.layout = .init(slots:[
      .init(id:.init("s0"),root:.leaf(id:.init("c0"),tabId:.init("tab-0"))),
      .init(id:.init("s1"),root:.leaf(id:.init("c1"),tabId:.init("tab-1")))])
    let client = try NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.addingSessionCapture(api))
    let session = try NativeBrowserWindowSession(client:client,confirmClose:{ _ in false },
      resolveNavigation:{ _ in .cancel },onDecisionCompletion:{ _ in },onDecisionFailure:{ _,_ in })
    try session.start(); try await until { session.observation != nil }
    let shown = try XCTUnwrap(session.observation), copies = fake.catalogCopies
    let product = FakeNativeSessionProductSource()
    let candidate = try await session.prepareSessionPersistence(from:shown,productSource:product,surfacePolicy:product.policy())
    XCTAssertEqual(candidate.sourceSnapshot,shown.snapshot)
    XCTAssertEqual(candidate.retainedWebContentsIDs,[100,101])
    XCTAssertEqual(product.checks,2); XCTAssertEqual(product.snapshots,1)
    XCTAssertEqual(fake.catalogCopies,copies); XCTAssertEqual(session.observation,shown)
    XCTAssertEqual(try client.activation(of:100,expecting:shown.snapshot).commandID,1)
    XCTAssertEqual(fake.createCalls,0)
    try await session.shutdown()
  }

  @MainActor func testProductPersistencePrivateAndStaleFactsNeverEscapeToStorage() async throws {
    let fake = fake(); fake.sessionCapture.revision = fake.presentationRevision
    fake.sessionCapture.session.layout = .init(slots:[
      .init(id:.init("s0"),root:.leaf(id:.init("c0"),tabId:.init("tab-0"))),
      .init(id:.init("s1"),root:.leaf(id:.init("c1"),tabId:.init("tab-1")))])
    let session = try NativeBrowserWindowSession(client:NativeBrowserClient(nativeContentView:fake.nativeView,
      api:FakeBrowser.addingSessionCapture(api)),confirmClose:{ _ in false },
      resolveNavigation:{ _ in .cancel },onDecisionCompletion:{ _ in },onDecisionFailure:{ _,_ in })
    try session.start(); try await until { session.observation != nil }
    let shown = try XCTUnwrap(session.observation), product = FakeNativeSessionProductSource()
    product.privateMode = true
    do { _ = try await session.prepareSessionPersistence(from:shown,productSource:product,surfacePolicy:product.policy()); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionPersistenceError,.privateSession) }
    XCTAssertEqual(fake.sessionCapture.copies,0)
    product.privateMode = false; product.failCheck = 1
    do { _ = try await session.prepareSessionPersistence(from:shown,productSource:product,surfacePolicy:product.policy()); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionPersistenceError,.staleProductSnapshot) }
    XCTAssertEqual(fake.sessionCapture.copies,0)
    product.checks = 0; product.failCheck = 2
    do { _ = try await session.prepareSessionPersistence(from:shown,productSource:product,surfacePolicy:product.policy()); XCTFail() }
    catch { XCTAssertEqual(error as? NativeSessionPersistenceError,.staleProductSnapshot) }
    XCTAssertEqual(fake.sessionCapture.copies,1); XCTAssertEqual(session.observation,shown)
    try await session.shutdown()
  }

  @MainActor func testProductPersistenceRejectsNativeInvalidationDuringCaptureWorker() async throws {
    let fake = fake(); fake.sessionCapture.revision = fake.presentationRevision
    fake.sessionCapture.session.layout = .init(slots:[
      .init(id:.init("s0"),root:.leaf(id:.init("c0"),tabId:.init("tab-0"))),
      .init(id:.init("s1"),root:.leaf(id:.init("c1"),tabId:.init("tab-1")))])
    let entered = expectation(description:"capture entered"), unblock = DispatchSemaphore(value:0)
    fake.sessionCapture.onRead = {
      entered.fulfill(); XCTAssertEqual(unblock.wait(timeout:.now()+5),.success)
    }
    let session = try NativeBrowserWindowSession(client:NativeBrowserClient(nativeContentView:fake.nativeView,
      api:FakeBrowser.addingSessionCapture(api)),confirmClose:{ _ in false },
      resolveNavigation:{ _ in .cancel },onDecisionCompletion:{ _ in },onDecisionFailure:{ _,_ in })
    try session.start(); try await until { session.observation != nil }
    let shown = try XCTUnwrap(session.observation), product = FakeNativeSessionProductSource()
    let pending = Task { try await session.prepareSessionPersistence(from:shown,productSource:product,surfacePolicy:product.policy()) }
    await fulfillment(of:[entered],timeout:3)
    fake.state.model_revision += 1; fake.notify(); unblock.signal()
    do { _ = try await pending.value; XCTFail("stale product candidate escaped") }
    catch { XCTAssertEqual(error as? NativeBrowserClientError,.observationInvalidated) }
    try await session.shutdown()
  }

  @MainActor func testCoherentCaptureReleasesBothNativeValuesBeforeDelivery() async throws {
    let fake = fake()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
    defer { try? client.close() }
    let value = try await client.readWindowObservation()
    XCTAssertEqual(value.catalog.snapshot, value.activeNavigation?.snapshot)
    XCTAssertEqual(value.catalog.snapshot, value.layout.snapshot)
    XCTAssertEqual(fake.layout.releases, 1)
    XCTAssertEqual(value.activeNavigation?.webContentsID, 100)
    XCTAssertEqual(value.catalog.tabs.map(\.webContentsID), [100, 101])
    XCTAssertEqual(fake.catalogCopies, 1)
    XCTAssertEqual(fake.catalogReleases, 1)
    XCTAssertEqual(fake.navigation.copies, 1)
    XCTAssertEqual(fake.navigation.releases, 1)
  }

  @MainActor func testMixedRevisionCaptureIsRejectedWithoutRepair() async throws {
    let fake = fake()
    fake.navigation.mutate = { $0.view.pointee.window_presentation_revision += 1 }
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
    defer { try? client.close() }
    do {
      _ = try await client.readWindowObservation()
      XCTFail("mixed revision observation accepted")
    } catch { XCTAssertEqual(error as? NativeBrowserClientError, .observationInvalidated) }
    XCTAssertEqual(fake.catalogReleases, 1)
    XCTAssertEqual(fake.navigation.releases, 1)
  }

  @MainActor func testEmptyWindowDoesNotReadOrInventNavigation() async throws {
    let fake = fake()
    fake.state.active_web_contents_id = -1
    fake.state.tab_count = 0
    fake.mutateCatalog = { [unowned fake] catalog in
      catalog.view.pointee.state = fake.state
      catalog.view.pointee.tab_count = 0
      catalog.view.pointee.group_count = 0
    }
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
    defer { try? client.close() }
    let value = try await client.readWindowObservation()
    XCTAssertTrue(value.catalog.tabs.isEmpty)
    XCTAssertNil(value.activeNavigation)
    XCTAssertEqual(fake.navigation.copies, 0)
  }

  @MainActor func testCaptureCannotDeliverAfterClientCloses() async throws {
    let fake = fake()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
    fake.navigation.onRelease = { try? client.close() }
    do {
      _ = try await client.readWindowObservation()
      XCTFail("closed client delivered observation")
    } catch { XCTAssertEqual(error as? NativeBrowserClientError, .closed) }
    fake.navigation.onRelease = nil
    XCTAssertEqual(fake.closed, 1)
  }

  @MainActor func testInitializationFailureReleasesClientAndLease() throws {
    let fake = fake()
    fake.viewports.acquireStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    XCTAssertThrowsError(try session(fake))
    XCTAssertEqual(fake.closed, 1)
    XCTAssertNil(fake.decisions.callback)
  }

  @MainActor func testOneInitialProjectionCoalescedUpdatesAndNoIdlePolling() async throws {
    let fake = fake()
    let session = try session(fake)
    var deliveries = [NativeBrowserWindowObservation]()
    session.onObservation = { if case .success(let value) = $0 { deliveries.append(value) } }
    XCTAssertEqual(session.phase, .ready)
    XCTAssertEqual(fake.catalogCopies, 0)
    try session.start()
    try await until { deliveries.count == 1 }
    XCTAssertEqual(fake.catalogCopies, 1)
    // Hundreds of native callbacks on this UI stack require only one capture.
    for _ in 0..<200 { fake.presentationRevision += 1; fake.notify() }
    try await until { deliveries.last?.snapshot.presentationRevision == fake.presentationRevision }
    XCTAssertEqual(fake.catalogCopies, 2)
    let settledCopies = fake.catalogCopies
    for _ in 0..<50 { fake.notify() }
    try await Task.sleep(for: .milliseconds(25))
    XCTAssertEqual(fake.catalogCopies, settledCopies)
    XCTAssertEqual(deliveries.count, 2)
    try await session.shutdown()
    XCTAssertEqual(session.phase, .stopped)
    XCTAssertNil(session.observation)
    XCTAssertEqual(fake.closed, 1)
  }

  @MainActor func testInvalidationDuringDecodeNeverPublishesFormerActiveTab() async throws {
    let fake = fake()
    let session = try session(fake)
    var delivered = [Int32]()
    session.onObservation = { if case .success(let value) = $0 { delivered.append(value.snapshot.activeWebContentsID) } }
    fake.navigation.onRelease = {
      fake.navigation.onRelease = nil
      fake.state.model_revision += 1
      fake.state.active_web_contents_id = 101
      fake.presentationRevision += 1
      fake.notify()
    }
    try session.start()
    try await until { session.observation != nil }
    XCTAssertEqual(delivered, [101])
    XCTAssertEqual(session.observation?.activeNavigation?.webContentsID, 101)
    XCTAssertEqual(fake.catalogCopies, 2)
    try await session.shutdown()
  }

  @MainActor func testGroupCreationUsesShownFencesAndCoalescesFreshObservation() async throws {
    let fake = fake()
    var table = api
    table.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_CREATE)
    table.create_group = FakeBrowser.groupCreationAPI.create_group
    let session = try NativeBrowserWindowSession(
      client:NativeBrowserClient(nativeContentView:fake.nativeView,api:table),
      confirmClose:{_ in false},resolveNavigation:{_ in .cancel},
      onDecisionCompletion:{_ in},onDecisionFailure:{_,_ in})
    try session.start()
    try await until {session.observation != nil}
    let shown = try XCTUnwrap(session.observation)
    fake.state.model_revision += 1
    for _ in 0..<20 {
      let result = try session.createGroup([100],properties:.init(title:"Native"),from:shown)
      XCTAssertTrue(result.succeeded);XCTAssertEqual(result.createdNativeGroupID,42)
      XCTAssertEqual(session.observation,shown)
    }
    XCTAssertTrue(fake.groupCreation.calls.allSatisfy {
      $0.model == shown.snapshot.modelRevision && $0.layout == shown.snapshot.layoutRevision})
    XCTAssertEqual(fake.catalogCopies,1)
    try await until {session.observation?.snapshot.modelRevision == fake.state.model_revision}
    XCTAssertEqual(fake.catalogCopies,2)
    try await Task.sleep(for:.milliseconds(25))
    XCTAssertEqual(fake.catalogCopies,2)
    try await session.shutdown()
    XCTAssertThrowsError(try session.createGroup([100],from:shown))
    XCTAssertEqual(fake.groupCreation.calls.count,20)
  }

  @MainActor func testRelativeCreationUsesShownFencesWithoutInstallingOrRetryingReceipt() async throws {
    let fake = fake()
    let session = try NativeBrowserWindowSession(
      client:NativeBrowserClient(nativeContentView:fake.nativeView,api:FakeBrowser.addingCreateAfter(api)),
      confirmClose:{_ in false},resolveNavigation:{_ in .cancel},
      onDecisionCompletion:{_ in},onDecisionFailure:{_,_ in})
    try session.start()
    try await until {session.observation != nil}
    let shown = try XCTUnwrap(session.observation)
    fake.state.model_revision += 1
    fake.createAfter.status = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION)
    let result = try session.create(.init(),after:100,from:shown)
    XCTAssertFalse(result.succeeded)
    XCTAssertNil(result.createdWebContentsID)
    XCTAssertEqual(session.observation,shown)
    XCTAssertEqual(fake.createAfter.calls.first?.create.model,shown.snapshot.modelRevision)
    XCTAssertEqual(fake.createAfter.calls.first?.create.layout,shown.snapshot.layoutRevision)
    XCTAssertEqual(fake.createAfter.calls.first?.anchor,100)
    XCTAssertEqual(fake.catalogCopies,1)
    try await until {session.observation?.snapshot.modelRevision == fake.state.model_revision}
    XCTAssertEqual(fake.catalogCopies,2)
    XCTAssertEqual(fake.createAfter.calls.count,1)
    XCTAssertEqual(fake.createCalls,0)
    try await session.shutdown()
    XCTAssertThrowsError(try session.create(.init(),after:100,from:shown))
  }

  @MainActor func testDuplicationUsesShownFencesAndInvalidatesWithoutReceiptProjectionOrRetry() async throws {
    let fake = fake()
    let session = try NativeBrowserWindowSession(
      client: NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.addingDuplication(api)),
      confirmClose: { _ in false }, resolveNavigation: { _ in .cancel },
      onDecisionCompletion: { _ in }, onDecisionFailure: { _, _ in })
    try session.start()
    try await until { session.observation != nil }
    let shown = try XCTUnwrap(session.observation)
    fake.state.model_revision += 1
    fake.duplication.status = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION)
    let result = try session.duplicate(100, active: false, from: shown)
    XCTAssertFalse(result.succeeded); XCTAssertNil(result.createdWebContentsID)
    XCTAssertEqual(session.observation, shown)
    XCTAssertEqual(fake.duplication.calls.first?.model, shown.snapshot.modelRevision)
    XCTAssertEqual(fake.duplication.calls.first?.layout, shown.snapshot.layoutRevision)
    XCTAssertEqual(fake.duplication.calls.first?.source, 100)
    XCTAssertEqual(fake.duplication.calls.first?.flags, 0)
    try await until { session.observation?.snapshot.modelRevision == fake.state.model_revision }
    XCTAssertEqual(fake.duplication.calls.count, 1); XCTAssertEqual(fake.createCalls, 0)
    try await session.shutdown()
    XCTAssertThrowsError(try session.duplicate(100, from: shown))
  }

  @MainActor func testCommandsUseShownFencesAndNeverInstallReceiptsAsProjection() async throws {
    let fake = fake()
    let session = try session(fake)
    try session.start()
    try await until { session.observation != nil }
    let shown = try XCTUnwrap(session.observation)
    fake.state.model_revision += 7
    _ = try session.activate(101, from: shown)
    XCTAssertEqual(fake.received?.expected_model_revision, shown.snapshot.modelRevision)
    XCTAssertEqual(session.observation, shown)
    _ = try session.create(.init(url: "about:blank"), from: shown)
    XCTAssertEqual(fake.receivedCreation?.model, shown.snapshot.modelRevision)
    XCTAssertEqual(session.observation, shown)
    try await session.shutdown()
    XCTAssertThrowsError(try session.activate(100, from: shown)) {
      XCTAssertEqual($0 as? NativeBrowserWindowSessionError, .notRunning)
    }
  }

  @MainActor func testSupersededGeometryCoalescesFreshObservationWithoutReplaying() async throws {
    for layoutOnly in [false, true] {
      let fake = fake(), session = try session(fake)
      var failures = 0
      session.onObservation = { if case .failure = $0 { failures += 1 } }
      try session.start()
      try await until { session.observation != nil }
      let shown = try XCTUnwrap(session.observation)
      if layoutOnly { fake.state.layout_revision += 1 }
      else { fake.state.model_revision += 1; fake.state.active_web_contents_id = 101 }
      fake.presentationRevision += 1
      fake.viewports.forcedStatus = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION)
      let frames = [NativeBrowserViewport(webContentsID:100,x:12,y:40,width:500,height:600)]
      // Native callbacks have not arrived yet. Repeated AppKit layout work must
      // coalesce one new read, never replay old targets against newer fences.
      for _ in 0..<20 {
        let result = try session.present(frames,from:shown)
        XCTAssertTrue(result.superseded)
        XCTAssertFalse(result.succeeded)
        XCTAssertFalse(result.receipt.command.changed)
        XCTAssertEqual(session.observation,shown)
        XCTAssertEqual(fake.viewports.receivedModel,shown.snapshot.modelRevision)
        XCTAssertEqual(fake.viewports.receivedLayout,shown.snapshot.layoutRevision)
      }
      try await until { session.observation?.snapshot.layoutRevision == fake.state.layout_revision &&
        session.observation?.snapshot.modelRevision == fake.state.model_revision }
      XCTAssertEqual(fake.catalogCopies,2)
      XCTAssertEqual(fake.viewports.presentations,20)
      XCTAssertEqual(failures,0)
      try await Task.sleep(for:.milliseconds(25))
      XCTAssertEqual(fake.catalogCopies,2)
      XCTAssertEqual(fake.viewports.presentations,20)
      try await session.shutdown()
    }
  }

  @MainActor func testViewportFailureDoesNotTriggerAutomaticRetryOrHidePossibleMutation() async throws {
    let fake = fake(), session = try session(fake)
    try session.start()
    try await until { session.observation != nil }
    let shown = try XCTUnwrap(session.observation)
    let frame = NativeBrowserViewport(webContentsID:100,x:0,y:0,width:500,height:600)
    for (status,changed) in [(ELECTRON_NATIVE_BROWSER_BUSY,false),
                            (ELECTRON_NATIVE_BROWSER_MUTATION_FAILED,true),
                            (ELECTRON_NATIVE_BROWSER_STALE_REVISION,true)] {
      fake.viewports.forcedStatus = UInt32(status)
      fake.viewports.forcedChanged = changed
      fake.state.model_revision += 1
      let result = try session.present([frame],from:shown)
      XCTAssertFalse(result.superseded)
      XCTAssertFalse(result.succeeded)
      XCTAssertEqual(result.receipt.command.changed,changed)
    }
    try await Task.sleep(for:.milliseconds(25))
    XCTAssertEqual(fake.catalogCopies,1)
    XCTAssertEqual(fake.viewports.presentations,3)
    XCTAssertEqual(session.observation,shown)
    try await session.shutdown()
  }

  func testSupersededPresentationRequiresFreshNonmutatingSameWindowEvidence() throws {
    let owner = UUID()
    func snapshot(model:UInt64 = 7,layout:UInt64 = 4,window:Int32 = 3) -> NativeBrowserSnapshot {
      .init(.init(model_revision:model,layout_revision:layout,window_session_id:window,
        active_web_contents_id:100,tab_count:1,reserved:0),owner:owner)
    }
    let shown = snapshot()
    func result(status:UInt32 = UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION),
                changed:Bool = false,replayed:Bool = false,model:UInt64 = 8,layout:UInt64 = 4,
                window:Int32 = 3,hasSnapshot:Bool = true,lease:UInt32? = 1) throws -> NativeBrowserWindowPresentationOutcome {
      let viewport = try lease.map { try NativeBrowserViewportSnapshot(
        .init(revision:5,count:1,owned:$0),owner:owner) }
      return .init(receipt:.init(command:.init(status:status,changed:changed,replayed:replayed,
        snapshot:hasSnapshot ? snapshot(model:model,layout:layout,window:window) : nil),viewport:viewport),shown:shown)
    }
    XCTAssertTrue(try result().superseded)
    XCTAssertTrue(try result(model:7,layout:5).superseded)
    XCTAssertFalse(try result(status:UInt32(ELECTRON_NATIVE_BROWSER_OK)).superseded)
    XCTAssertFalse(try result(status:UInt32(ELECTRON_NATIVE_BROWSER_MUTATION_FAILED)).superseded)
    XCTAssertFalse(try result(changed:true).superseded)
    XCTAssertFalse(try result(replayed:true).superseded)
    XCTAssertFalse(try result(model:7).superseded)
    XCTAssertFalse(try result(model:6,layout:5).superseded)
    XCTAssertFalse(try result(layout:3).superseded)
    XCTAssertFalse(try result(window:9).superseded)
    XCTAssertFalse(try result(hasSnapshot:false).superseded)
    XCTAssertFalse(try result(lease:nil).superseded)
    XCTAssertFalse(try result(lease:0).superseded)
  }

  @MainActor func testForeignShownObservationCannotCrossWindowOwners() async throws {
    let first = fake(), second = fake()
    let session = try session(first)
    let foreign = try NativeBrowserClient(nativeContentView: second.nativeView, api: api)
    let shown = try await foreign.readWindowObservation()
    try session.start()
    XCTAssertThrowsError(try session.activate(100, from: shown)) {
      XCTAssertEqual($0 as? NativeBrowserClientError, .wrongClient)
    }
    XCTAssertEqual(first.activations, 0)
    try await session.shutdown()
    try foreign.close()
  }

  @MainActor func testShutdownCancelsPendingNavigationAndWaitsForTerminalCallback() async throws {
    let fake = fake()
    let session = try session(fake)
    try session.start()
    try await until { session.observation != nil }
    let shown = try XCTUnwrap(session.observation)
    let navigation = Task { try await session.navigate(.back, from: shown) }
    try await until { fake.navigationDispatch.received.count == 1 }
    let request = fake.navigationDispatch.received[0]
    XCTAssertEqual(request.model, shown.snapshot.modelRevision)
    XCTAssertEqual(request.navigation, shown.activeNavigation?.navigationRevision)
    let shutdown = Task { try await session.shutdown() }
    try await until { fake.navigationDispatch.cancellations == [request.id] }
    XCTAssertEqual(session.phase, .stopping)
    XCTAssertNil(session.observation)
    XCTAssertEqual(fake.closed, 0)
    fake.navigationDispatch.complete(request.id, state: fake.state,
      status: ELECTRON_NATIVE_BROWSER_BEFOREUNLOAD_CANCELLED, disposition: ELECTRON_NATIVE_NAVIGATION_NOT_DISPATCHED)
    _ = try await navigation.value
    try await shutdown.value
    XCTAssertEqual(session.phase, .stopped)
    XCTAssertEqual(fake.closed, 1)
    try await session.shutdown()
    XCTAssertEqual(fake.closed, 1)
  }

  @MainActor func testWindowLossClearsProjectionAndShutsDownWithoutStaleDelivery() async throws {
    let fake = fake()
    let session = try session(fake)
    var errors = 0
    session.onObservation = { if case .failure = $0 { errors += 1 } }
    try session.start()
    try await until { session.observation != nil }
    fake.notify(UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED))
    XCTAssertNil(session.observation)
    XCTAssertEqual(session.phase, .stopping)
    try await until { session.phase == .stopped }
    XCTAssertEqual(errors, 1)
    XCTAssertEqual(fake.closed, 1)
  }
}
