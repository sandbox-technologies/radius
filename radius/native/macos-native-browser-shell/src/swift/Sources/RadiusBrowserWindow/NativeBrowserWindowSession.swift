import Foundation
import RadiusBrowserBridge
import RadiusSessionPersistence

public enum NativeBrowserWindowSessionError: Error, Equatable {
  case notRunning
  case noActivePage
  case observationSequenceExhausted
  case persistenceNotConfigured
  case persistenceAlreadyConfigured
  case persistenceCommitUnconfirmed(NativeSessionStoreError)
}

/// Window-scoped native orchestration. Owns the sole bridge client for this
/// coordinator, its observation work, viewport lease and decision lifetime.
/// Product services supply explicit UI decisions; there is no renderer fallback.
@MainActor
public final class NativeBrowserWindowSession {
  public enum Phase: Equatable, Sendable { case ready, running, flushing, stopping, stopped }
  public private(set) var phase: Phase = .ready
  public private(set) var observation: NativeBrowserWindowObservation?
  public var onObservation: ((Result<NativeBrowserWindowObservation, any Error>) -> Void)?
  public private(set) var lastPersistenceCompletion: NativeSessionSaveCompletion?

  private let client: NativeBrowserClient
  private let confirmClose: @MainActor (NativeBrowserBeforeUnloadPrompt) async -> Bool
  private var refreshTask: Task<Void, Never>?
  private var shutdownTask: Task<Void, any Error>?
  private var generation: UInt64 = 0
  private var newestInvalidation: NativeBrowserSnapshot?
  private var persistence: NativeBrowserWindowPersistence?
  private var discardPersistence = false
  // Includes presentation changes that can invalidate a decoded result even
  // though no model/layout command fence changed.
  private let windowSessionID: Int32

  public convenience init(
    nativeContentView: UnsafeMutableRawPointer,
    confirmClose: @escaping @MainActor (NativeBrowserBeforeUnloadPrompt) async -> Bool,
    resolveNavigation: @escaping @MainActor (NativeBrowserNavigationDecision) async throws -> NativeBrowserNavigationDecisionAnswer,
    onDecisionCompletion: @escaping @MainActor (NativeBrowserNavigationDecisionCompletion) -> Void,
    onDecisionFailure: @escaping @MainActor (UInt64, any Error) -> Void
  ) throws {
    try self.init(client: NativeBrowserClient(nativeContentView: nativeContentView),
      confirmClose: confirmClose, resolveNavigation: resolveNavigation,
      onDecisionCompletion: onDecisionCompletion, onDecisionFailure: onDecisionFailure)
  }

  // Tests may supply an ABI double. The client transfers exclusive ownership;
  // production always opens its own handle with the public native export.
  init(client: NativeBrowserClient,
       confirmClose: @escaping @MainActor (NativeBrowserBeforeUnloadPrompt) async -> Bool,
       resolveNavigation: @escaping @MainActor (NativeBrowserNavigationDecision) async throws -> NativeBrowserNavigationDecisionAnswer,
       onDecisionCompletion: @escaping @MainActor (NativeBrowserNavigationDecisionCompletion) -> Void,
       onDecisionFailure: @escaping @MainActor (UInt64, any Error) -> Void) throws {
    self.client = client
    self.confirmClose = confirmClose
    do {
      windowSessionID = try client.readSnapshot().windowSessionID
      _ = try client.acquireViewportOwnership()
      try client.acquireNavigationDecisions(resolve: resolveNavigation,
        onCompletion: onDecisionCompletion, onFailure: onDecisionFailure)
    } catch {
      try? client.close()
      throw error
    }
    client.onObservation = { [weak self] result in self?.receive(result) }
  }

  public func start() throws {
    guard phase == .ready else { throw NativeBrowserWindowSessionError.notRunning }
    phase = .running
    invalidate()
  }

  private func receive(_ result: NativeBrowserClient.Observation) {
    guard phase == .ready || allowsCapture else { return }
    switch result {
    case .success(let value):
      guard value.windowSessionID == windowSessionID else {
        fail(NativeBrowserClientError.wrongClient)
        return
      }
      if let newestInvalidation, covers(newestInvalidation, value) { return }
      newestInvalidation = value
      if allowsCapture { invalidate() }
    case .failure(let error):
      fail(error)
    }
  }

  private func invalidate() {
    guard allowsCapture else { return }
    persistence?.invalidate()
    guard generation < UInt64.max else {
      fail(NativeBrowserWindowSessionError.observationSequenceExhausted)
      return
    }
    generation += 1
    guard refreshTask == nil else { return }
    refreshTask = Task { @MainActor [weak self] in await self?.refresh() }
  }

  private func refresh() async {
    defer { refreshTask = nil }
    while allowsCapture && !Task.isCancelled {
      let capturedGeneration = generation
      do {
        let next = try await client.readWindowObservation()
        guard allowsCapture, !Task.isCancelled else { return }
        // A newer invalidation is handled by one further capture, not a fanout
        // of decoders/tasks. Native callbacks coalesce while this worker runs.
        if generation != capturedGeneration { continue }
        if let newestInvalidation, !covers(next.snapshot, newestInvalidation) {
          throw NativeBrowserClientError.observationInvalidated
        }
        let live = try client.readSnapshot()
        guard next.snapshot.windowSessionID == live.windowSessionID,
              next.snapshot.modelRevision == live.modelRevision,
              next.snapshot.layoutRevision == live.layoutRevision else {
          // Await the already-scheduled native invalidation; do not poll.
          return
        }
        if observation != next {
          observation = next
          persistence?.invalidate()
          onObservation?(.success(next))
        }
      } catch is CancellationError { return }
      catch {
        guard allowsCapture, !Task.isCancelled else { return }
        onObservation?(.failure(error))
      }
      // A synchronous presentation callback may itself issue a native command.
      if generation == capturedGeneration { return }
    }
  }

  private func covers(_ value: NativeBrowserSnapshot, _ other: NativeBrowserSnapshot) -> Bool {
    value.windowSessionID == other.windowSessionID && value.modelRevision >= other.modelRevision &&
      value.layoutRevision >= other.layoutRevision &&
      (value.presentationRevision ?? 0) >= (other.presentationRevision ?? 0)
  }

  private func fail(_ error: any Error) {
    discardPersistence = true; persistence?.abort()
    observation = nil
    phase = .stopping
    refreshTask?.cancel()
    onObservation?(.failure(error))
    Task { @MainActor [self] in
      do { try await shutdown(persistence:.discardPending) }
      catch { onObservation?(.failure(error)) }
    }
  }

  private func requireRunning() throws {
    guard phase == .running else { throw NativeBrowserWindowSessionError.notRunning }
  }

  private var allowsCapture: Bool { phase == .running || phase == .flushing }
  private func requireCapture() throws {
    guard allowsCapture else { throw NativeBrowserWindowSessionError.notRunning }
  }

  /// Opt-in only after native profile ownership has withdrawn legacy writers.
  /// Product changes are observed directly; this never replaces onObservation.
  public func configurePersistence(coordinator: NativeSessionSaveCoordinator,
      productSource: any NativeSessionObservedProductSource, surfacePolicy: NativeSessionSurfacePolicy,
      acknowledging warnings: NativeBrowserSessionCaptureWarnings = [],
      onFailure: @escaping @MainActor (any Error) -> Void) throws {
    guard phase == .ready || phase == .running else { throw NativeBrowserWindowSessionError.notRunning }
    guard persistence == nil else { throw NativeBrowserWindowSessionError.persistenceAlreadyConfigured }
    persistence = try NativeBrowserWindowPersistence(window:self,coordinator:coordinator,product:productSource,
      policy:surfacePolicy,warnings:warnings,failure:onFailure)
  }

  public func flushPersistence() async throws -> NativeSessionSaveCompletion {
    try requireCapture()
    guard let persistence else { throw NativeBrowserWindowSessionError.persistenceNotConfigured }
    let completed = try await persistence.flush(); lastPersistenceCompletion = completed
    return completed
  }

  func recordSessionSave(_ completed: NativeSessionSaveCompletion) { lastPersistenceCompletion = completed }

  func isSessionPersistenceCurrent(_ candidate: NativeSessionPersistenceCandidate) -> Bool {
    guard observation?.snapshot == candidate.sourceSnapshot else { return false }
    return (try? isPersistenceSnapshotCurrent(candidate.sourceSnapshot)) == true
  }

  func isReadyForSessionPersistence() throws -> Bool {
    guard allowsCapture, let observation else { return false }
    return try isPersistenceSnapshotCurrent(observation.snapshot)
  }

  private func isPersistenceSnapshotCurrent(_ captured: NativeBrowserSnapshot) throws -> Bool {
    guard allowsCapture else { return false }
    let live = try client.readSnapshot()
    // Compact native state has no presentation revision. The shown snapshot
    // and latest native invalidation fence it, rather than inventing a value.
    return live.windowSessionID == captured.windowSessionID && live.modelRevision == captured.modelRevision &&
      live.layoutRevision == captured.layoutRevision && live.activeWebContentsID == captured.activeWebContentsID &&
      live.tabCount == captured.tabCount && (newestInvalidation.map { covers(captured,$0) } ?? true)
  }

  /// Commands deliberately use the observation shown to the user, not freshly
  /// read fences pasted over an old row, URL, history entry or layout.
  public func activate(_ id: Int32, from shown: NativeBrowserWindowObservation) throws -> NativeBrowserCommandOutcome {
    try requireRunning()
    let result = try client.activate(id, expecting: shown.snapshot)
    invalidate()
    return result
  }

  public func reorder(_ ids: [Int32], to index: Int32,
                      from shown: NativeBrowserWindowObservation) throws -> NativeBrowserCommandOutcome {
    try requireRunning()
    let result = try client.execute(client.reordering(ids, to: index, expecting: shown.snapshot))
    invalidate()
    return result
  }

  public func setPinned(_ id: Int32, pinned: Bool, at index: Int32? = nil,
                        from shown: NativeBrowserWindowObservation) throws -> NativeBrowserCommandOutcome {
    try requireRunning()
    let result = try client.execute(client.pinning(id, pinned: pinned, at: index, expecting: shown.snapshot))
    invalidate()
    return result
  }

  public func moveToGroup(_ id: Int32, group: Int32?, at index: Int32,
                          from shown: NativeBrowserWindowObservation) throws -> NativeBrowserCommandOutcome {
    try requireRunning()
    let result = try client.execute(client.grouping(id, into: group, at: index, expecting: shown.snapshot))
    invalidate()
    return result
  }

  public func create(_ options: NativeBrowserCreateOptions, after webContentsID: Int32? = nil,
                     from shown: NativeBrowserWindowObservation) throws -> NativeBrowserCreationOutcome {
    try requireRunning()
    let result = try client.create(options, after: webContentsID, expecting: shown.snapshot)
    invalidate()
    return result
  }

  public func duplicate(_ webContentsID: Int32, active: Bool = true,
                        from shown: NativeBrowserWindowObservation) throws -> NativeBrowserCreationOutcome {
    try requireRunning()
    let result = try client.execute(client.duplication(webContentsID, active: active, expecting: shown.snapshot))
    invalidate()
    return result
  }

  public func captureSession(from shown: NativeBrowserWindowObservation) async throws -> NativeBrowserSessionCapture {
    try requireCapture()
    let captured = try await client.readSessionCapture()
    try requireCapture()
    // A product annotation join must use exactly the observation captured by
    // the engine. Never combine old UI metadata with newly captured tab state.
    guard captured.snapshot == shown.snapshot else { throw NativeBrowserClientError.observationInvalidated }
    return captured
  }

  public func prepareSessionPersistence(
    from shown: NativeBrowserWindowObservation, productSource: any NativeSessionProductSource,
    surfacePolicy: NativeSessionSurfacePolicy,
    acknowledging warnings: NativeBrowserSessionCaptureWarnings = []
  ) async throws -> NativeSessionPersistenceCandidate {
    try requireCapture()
    guard observation == shown else { throw NativeBrowserClientError.observationInvalidated }
    let product = try productSource.sessionProductSnapshot(for: shown.snapshot)
    guard !product.offTheRecord else { throw NativeSessionPersistenceError.privateSession }
    guard product.engineSnapshot == shown.snapshot, productSource.isCurrent(product) else {
      throw NativeSessionPersistenceError.staleProductSnapshot
    }
    let capturedGeneration = generation
    let capture = try await captureSession(from: shown)
    let candidate = try await NativeSessionPersistencePreparation.prepare(capture, product: product,
      surfacePolicy: surfacePolicy, acknowledging: warnings)
    try requireCapture(); try Task.checkCancellation()
    guard generation == capturedGeneration, observation == shown else { throw NativeBrowserClientError.observationInvalidated }
    guard productSource.isCurrent(product) else { throw NativeSessionPersistenceError.staleProductSnapshot }
    return candidate
  }

  public func restore(_ saved: NativeBrowserRestorationSession,
                      options: NativeBrowserRestorationOptions = .init(),
                      from shown: NativeBrowserWindowObservation) async throws -> NativeBrowserRestorationOutcome {
    try requireRunning()
    let request = try await client.restoration(saved, options: options, expecting: shown.snapshot)
    try requireRunning()
    let result = try await client.execute(request)
    // Partial outcomes are not projections. Re-observe; never retry or fill
    // holes with URL-created tabs.
    invalidate()
    return result
  }

  public func updateGroup(_ group: Int32, properties: NativeBrowserGroupProperties,
                          from shown: NativeBrowserWindowObservation) throws -> NativeBrowserCommandOutcome {
    try requireRunning()
    let result = try client.execute(client.updatingGroup(group,properties:properties,expecting:shown.snapshot))
    invalidate()
    return result
  }

  public func createGroup(_ ids: [Int32], properties: NativeBrowserGroupProperties = .init(),
                          at index: Int32? = nil, from shown: NativeBrowserWindowObservation) throws -> NativeBrowserGroupCreationOutcome {
    try requireRunning()
    let result = try client.execute(client.creatingGroup(ids,properties:properties,at:index,expecting:shown.snapshot))
    invalidate()
    return result
  }

  public func closeTab(_ id: Int32, from shown: NativeBrowserWindowObservation) async throws -> NativeBrowserCommandOutcome {
    try requireRunning()
    let request = try client.closing(id, expecting: shown.snapshot)
    let result = try await client.execute(request, confirmBeforeUnload: confirmClose)
    invalidate()
    return result
  }

  public func navigate(_ action: NativeBrowserNavigationAction, from shown: NativeBrowserWindowObservation) async throws -> NativeBrowserNavigationDispatch {
    try requireRunning()
    guard let navigation = shown.activeNavigation else { throw NativeBrowserWindowSessionError.noActivePage }
    let request = try client.navigation(action, expecting: navigation)
    let result = try await client.execute(request)
    // The dispatch receipt is never installed as committed navigation state.
    invalidate()
    return result
  }

  public func present(_ viewports: [NativeBrowserViewport], from shown: NativeBrowserWindowObservation) throws -> NativeBrowserWindowPresentationOutcome {
    try requireRunning()
    let receipt = try client.present(viewports, from: shown)
    let result = NativeBrowserWindowPresentationOutcome(receipt: receipt, shown: shown.snapshot)
    // One coalesced read, never a retry/restamp of the rejected geometry. The
    // new native observation must pass decoding and projection before another
    // AppKit layout may prepare a new presentation command.
    if result.superseded { invalidate() }
    return result
  }

  public func focusPage(from shown: NativeBrowserWindowObservation) throws -> NativeBrowserViewportOutcome {
    try requireRunning()
    guard shown.snapshot.activeWebContentsID > 0 else { throw NativeBrowserWindowSessionError.noActivePage }
    return try client.execute(client.focusingViewport(shown.snapshot.activeWebContentsID,
      expecting: shown.snapshot, viewportState: client.readViewportSnapshot()))
  }

  public func blurPage(from shown: NativeBrowserWindowObservation) throws -> NativeBrowserViewportOutcome {
    try requireRunning()
    guard shown.snapshot.activeWebContentsID > 0 else { throw NativeBrowserWindowSessionError.noActivePage }
    return try client.execute(client.blurringViewport(shown.snapshot.activeWebContentsID,
      expecting: shown.snapshot, viewportState: client.readViewportSnapshot()))
  }

  /// Block new commands, drain native persistence while capture remains valid,
  /// then close the client. Failure retains ownership for retry/explicit discard.
  /// Close/beforeunload decisions must precede retireClosedWindow.
  public func shutdown(persistence policy: NativeBrowserPersistenceShutdownPolicy = .flushAndKeep) async throws {
    // A never-started window has no observed session to save. Preserve any
    // existing disk session, revoke its unused registration, and close normally.
    if policy == .discardPending || phase == .ready { discardPersistence = true; persistence?.abort() }
    if let shutdownTask { return try await shutdownTask.value }
    if phase == .stopped { return }
    phase = persistence != nil && !discardPersistence ? .flushing : .stopping
    let task = Task { @MainActor [self] in
      if let persistence {
        do {
          if let completed = try await persistence.finish(discardPersistence ? .discardPending : policy) {
            lastPersistenceCompletion = completed
            if case let .unconfirmed(error) = completed.receipt.durability, !discardPersistence {
              throw NativeBrowserWindowSessionError.persistenceCommitUnconfirmed(error)
            }
          }
        } catch {
          guard discardPersistence else { throw error }
          if let completed = try await persistence.finish(.discardPending) { lastPersistenceCompletion = completed }
        }
      }
      phase = .stopping; client.onObservation = nil; refreshTask?.cancel(); observation = nil
      try await client.shutdown()
    }
    shutdownTask = task
    do {
      try await task.value
      phase = .stopped
      persistence = nil
      onObservation = nil
      shutdownTask = nil
    } catch {
      shutdownTask = nil
      throw error
    }
  }
}
