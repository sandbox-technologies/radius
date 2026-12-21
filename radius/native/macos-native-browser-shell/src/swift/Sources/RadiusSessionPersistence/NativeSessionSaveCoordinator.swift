import Foundation
import ElectronBrowser

/// One native save queue per explicitly owned profile. This is not default
/// application wiring: legacy writers must be withdrawn before composition.
/// Dirty events are bounded by registered windows, never by event count.
@MainActor public final class NativeSessionSaveCoordinator {
  public enum Phase: Equatable, Sendable { case running, stopping, stopped }
  public private(set) var phase: Phase = .running
  public private(set) var storageFailure: (any Error)?
  public var onCompletion: ((NativeSessionSaveCompletion) -> Void)?
  public var onFailure: ((NativeSessionSaveRegistration?, any Error) -> Void)?

  private final class Entry {
    let registration: NativeSessionSaveRegistration
    let source: any NativeSessionSaveSource
    let onCompletion: ((NativeSessionSaveCompletion) -> Void)?
    let onFailure: ((any Error) -> Void)?
    var sequence: UInt64 = 0
    var dirty = false, detaching = false, retiring = false
    var deadline: Duration = .zero
    var failure: (any Error)?
    var completion: NativeSessionSaveCompletion?
    var waiters: [UUID:(UInt64,CheckedContinuation<NativeSessionSaveCompletion,any Error>)] = [:]
    init(_ registration: NativeSessionSaveRegistration, _ source: any NativeSessionSaveSource,
         onCompletion: ((NativeSessionSaveCompletion) -> Void)?, onFailure: ((any Error) -> Void)?) {
      self.registration = registration; self.source = source
      self.onCompletion = onCompletion; self.onFailure = onFailure
    }
  }
  private struct Work: Sendable {
    let registration: NativeSessionSaveRegistration, sequence: UInt64
    let task: Task<Void,Never>
  }
  private let owner = UUID(), profileID: NativeBrowserSessionKey
  private let storage: any NativeSessionSaveStorage
  private let debounce: Duration, clock: NativeSessionSaveClock
  private var entries: [NativeBrowserSessionKey:Entry] = [:]
  private var order: [NativeBrowserSessionKey] = []
  private var stored: NativeSessionSaveStoreState?
  private var timer: Task<Void,Never>?, work: Work?
  private var pumping = false, pumpRequested = false
  private var shutdownTask: Task<[NativeSessionSaveCompletion],any Error>?

  deinit { timer?.cancel(); work?.task.cancel() }

  public convenience init(profileID: NativeBrowserSessionKey, store: NativeSessionProfileStore) {
    self.init(profileID:profileID,storage:store,debounce:.milliseconds(350),clock:.continuous())
  }
  init(profileID: NativeBrowserSessionKey, storage: any NativeSessionSaveStorage,
       debounce: Duration, clock: NativeSessionSaveClock) {
    self.profileID = profileID; self.storage = storage; self.debounce = max(.zero,debounce); self.clock = clock
  }

  public func register(_ source: any NativeSessionSaveSource,
      onCompletion: ((NativeSessionSaveCompletion) -> Void)? = nil,
      onFailure: ((any Error) -> Void)? = nil) throws -> NativeSessionSaveRegistration {
    guard phase == .running else { throw NativeSessionSaveError.stopped }
    guard !source.sessionOffTheRecord else { throw NativeSessionSaveError.privateSession }
    if let storageFailure { throw storageFailure }
    func valid(_ key: NativeBrowserSessionKey) -> Bool {
      key.value.utf8.count <= 512 && !key.value.utf8.contains(0) && !key.value.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty
    }
    guard source.sessionProfileID == profileID, valid(profileID), valid(source.sessionWindowID) else { throw NativeSessionSaveError.wrongIdentity }
    guard entries[source.sessionWindowID] == nil else { throw NativeSessionSaveError.duplicateWindow }
    guard entries.count < 50 else { throw NativeSessionStoreError.limitExceeded }
    let registration = NativeSessionSaveRegistration(owner:owner,id:UUID(),windowID:source.sessionWindowID)
    entries[registration.windowID] = Entry(registration,source,onCompletion:onCompletion,onFailure:onFailure); order.append(registration.windowID)
    try invalidate(registration)
    return registration
  }

  /// Invoke at native invalidation time, before deferred UI projection. Cancels
  /// only this window's active work; a committed result must still be drained.
  public func invalidate(_ registration: NativeSessionSaveRegistration) throws {
    let entry = try entry(registration)
    guard phase != .stopped, !entry.detaching, !entry.retiring else { throw NativeSessionSaveError.stopped }
    guard entry.sequence < UInt64.max else { throw NativeSessionSaveError.sequenceExhausted }
    entry.sequence += 1; entry.dirty = true; entry.failure = nil
    entry.deadline = phase == .stopping || !entry.waiters.isEmpty ? clock.now() : clock.now()+debounce
    if work?.registration == registration { work?.task.cancel() }
    pump()
  }

  /// A barrier for this registration's current requested state. Multiple
  /// callers share a save. Cancelling one waiter never cancels other callers.
  public func flush(_ registration: NativeSessionSaveRegistration) async throws -> NativeSessionSaveCompletion {
    let entry = try entry(registration)
    guard phase != .stopped, !entry.detaching else { throw NativeSessionSaveError.stopped }
    if let storageFailure { throw storageFailure }
    if entry.failure != nil || (!entry.dirty && work?.registration != registration) { try invalidate(registration) }
    entry.deadline = clock.now()
    let id = UUID(), target = entry.sequence
    return try await withTaskCancellationHandler {
      try Task.checkCancellation()
      return try await withCheckedThrowingContinuation { continuation in
        entry.waiters[id] = (target,continuation); pump()
      }
    } onCancel: { [weak self] in
      Task { @MainActor in self?.cancelWaiter(id,registration:registration) }
    }
  }

  /// Call after the owner has quiesced its mutations. Flush failure retains the
  /// registration; discard drains any already committed result before release.
  @discardableResult public func detach(_ registration: NativeSessionSaveRegistration, flushing: Bool) async throws -> NativeSessionSaveCompletion? {
    let entry = try entry(registration)
    if flushing {
      repeat {
        let completed = try await flush(registration)
        if case .unconfirmed = completed.receipt.durability { return completed }
      } while entry.dirty || work?.registration == registration
    }
    guard entries[registration.windowID]?.registration == registration else { return entry.completion }
    try cancelPending(registration)
    if work?.registration == registration {
      let task = work!.task; task.cancel(); await task.value
    }
    finishWaiters(entry,error:NativeSessionSaveError.stopped)
    if entries[registration.windowID]?.registration == registration {
      entries.removeValue(forKey:registration.windowID); order.removeAll {$0 == registration.windowID}
    }
    pump(); return entry.completion
  }

  /// Synchronous lifetime revocation. Follow with detach(flushing:false) to
  /// await terminal IO and release the registration, including a late commit.
  public func cancelPending(_ registration: NativeSessionSaveRegistration) throws {
    let entry = try entry(registration)
    entry.detaching = true; entry.dirty = false
    if work?.registration == registration { work?.task.cancel() }
    else { finishWaiters(entry,error:NativeSessionSaveError.stopped) }
    pump()
  }

  /// Explicit closed-window retirement, not application-quit persistence.
  /// It shares the profile queue/CAS state and revokes further invalidations.
  public func retire(_ registration: NativeSessionSaveRegistration) async throws -> NativeSessionSaveCompletion {
    let entry = try entry(registration)
    guard phase == .running, !entry.retiring, !entry.detaching else { throw NativeSessionSaveError.stopped }
    if let storageFailure { throw storageFailure }
    guard entry.sequence < UInt64.max else { throw NativeSessionSaveError.sequenceExhausted }
    entry.sequence += 1; entry.retiring = true; entry.dirty = true; entry.failure = nil; entry.deadline = clock.now()
    if work?.registration == registration { work?.task.cancel() }
    pump()
    // Retiring an already closed native window is a lifecycle request. Caller
    // cancellation abandons its waiter, not the queued retirement. Successful
    // completion releases the registration even if that waiter has gone away.
    return try await flush(registration)
  }

  /// The application must quiesce producers before requesting shutdown. A
  /// failed/unconfirmed flush retains ownership in stopping phase for recovery;
  /// it never quietly closes the owner and loses the failure/commit receipt.
  public func shutdown(flushing: Bool) async throws -> [NativeSessionSaveCompletion] {
    if let shutdownTask { return try await shutdownTask.value }
    if phase == .stopped { return [] }
    phase = .stopping; timer?.cancel(); timer = nil
    let task = Task { @MainActor [self] in
      var completed: [NativeSessionSaveCompletion] = []
      if flushing {
        // First pass always captures each window. Further passes cover native
        // invalidations received while another window was being flushed.
        var first = true
        repeat {
          for id in order {
            guard let entry = entries[id], first || entry.dirty || work?.registration == entry.registration else { continue }
            let result = try await flush(entry.registration)
            completed.removeAll {$0.registration == result.registration}; completed.append(result)
            if case .unconfirmed = result.receipt.durability { return completed }
          }
          first = false
        } while entries.values.contains(where: { $0.dirty }) || work != nil
      }
      // Revoke every producer before awaiting any one active operation. A
      // discard must not accidentally start a different queued window save.
      for entry in entries.values { entry.detaching = true; entry.dirty = false }
      timer?.cancel(); timer = nil
      if let work { work.task.cancel(); await work.task.value }
      for entry in entries.values {
        if let result = entry.completion, !completed.contains(where: {$0.registration == result.registration}) {
          completed.append(result)
        }
        finishWaiters(entry,error:NativeSessionSaveError.stopped)
      }
      entries.removeAll(); order.removeAll()
      phase = .stopped; onCompletion = nil; onFailure = nil
      return completed
    }
    shutdownTask = task
    do { let result = try await task.value; shutdownTask = nil; return result }
    catch { shutdownTask = nil; throw error }
  }

  private func entry(_ registration: NativeSessionSaveRegistration) throws -> Entry {
    guard registration.owner == owner, let entry = entries[registration.windowID], entry.registration == registration else {
      throw NativeSessionSaveError.foreignRegistration
    }
    return entry
  }
  private func cancelWaiter(_ id: UUID, registration: NativeSessionSaveRegistration) {
    guard let entry = try? entry(registration), let waiter = entry.waiters.removeValue(forKey:id) else { return }
    waiter.1.resume(throwing:CancellationError())
  }
  private func finishWaiters(_ entry: Entry, error: any Error) {
    let waiters = entry.waiters; entry.waiters.removeAll()
    for waiter in waiters.values { waiter.1.resume(throwing:error) }
  }

  private func pump() {
    if pumping { pumpRequested = true; return }
    pumping = true
    repeat { pumpRequested = false; pumpOnce() } while pumpRequested
    pumping = false
  }

  private func pumpOnce() {
    timer?.cancel(); timer = nil
    guard phase != .stopped, storageFailure == nil, work == nil else { return }
    var pending: [Entry] = []
    for entry in order.compactMap({entries[$0]}) where entry.dirty && !entry.detaching && entry.failure == nil {
      do {
        var ready = entry.retiring
        if !ready { ready = try entry.source.isReadyForSessionSave() }
        if ready { pending.append(entry) }
      } catch {
        entry.failure = error; finishWaiters(entry,error:error); entry.onFailure?(error); onFailure?(entry.registration,error)
      }
    }
    guard let next = pending.min(by: {$0.deadline < $1.deadline}) else { return }
    let delay = next.deadline-clock.now()
    if delay > .zero {
      let clock = clock, deadline = next.deadline
      timer = Task { @MainActor [weak self] in
        do {
          let remaining = deadline-clock.now()
          if remaining > .zero { try await clock.sleep(remaining) }
          try Task.checkCancellation(); self?.timer = nil; self?.pump()
        }
        catch is CancellationError { /* cancellation revokes only this timer */ }
        catch { self?.halt(error) }
      }
      return
    }
    let registration = next.registration, sequence = next.sequence
    let task = Task { @MainActor [weak self] in
      guard let self else { return }; await save(registration,sequence:sequence)
    }
    work = Work(registration:registration,sequence:sequence,task:task)
  }

  private func save(_ registration: NativeSessionSaveRegistration, sequence: UInt64) async {
    var storageStage = false
    defer { work = nil; pump() }
    do {
      guard let entry = try? entry(registration) else { return }
      guard !entry.source.sessionOffTheRecord else { throw NativeSessionSaveError.privateSession }
      guard entry.source.sessionProfileID == profileID, entry.source.sessionWindowID == registration.windowID else { throw NativeSessionSaveError.wrongIdentity }
      storageStage = true
      if stored == nil { stored = try await storage.readSaveState() }
      try Task.checkCancellation(); storageStage = false
      guard !entry.source.sessionOffTheRecord else { throw NativeSessionSaveError.privateSession }
      let receipt: NativeSessionSaveReceipt
      if entry.retiring {
        storageStage = true
        if stored!.windowIDs.contains(registration.windowID) {
          let result = try await storage.retireWindow(registration.windowID,replacing:stored!.revision)
          stored = result.state; receipt = result.receipt
        } else {
          let fresh = try await storage.readSaveState()
          guard fresh.revision == stored!.revision else { throw NativeSessionStoreError.staleRead }
          receipt = .init(revision:fresh.revision,change:.alreadyAbsent,durability:.unchanged)
        }
      } else {
        let value = try await entry.source.prepareSessionSave()
        try Task.checkCancellation()
        guard entry.sequence == sequence, !entry.detaching, entry.source.isSessionSaveCurrent(value) else { throw NativeSessionSaveError.sourceNotCurrent }
        guard value.candidate.profileID == profileID, value.candidate.windowID == registration.windowID else { throw NativeSessionSaveError.wrongIdentity }
        storageStage = true
        let result = try await storage.saveCandidate(value.candidate,replacing:stored!.revision,updatedAt:clock.timestamp(),windowState:value.windowState,active:value.active)
        // Never drop this receipt because the task was cancelled after commit.
        stored = result.state; receipt = result.receipt
      }
      let completion = NativeSessionSaveCompletion(registration:registration,sequence:sequence,receipt:receipt)
      entry.completion = completion
      entry.onCompletion?(completion)
      if entry.sequence == sequence { entry.dirty = false }
      for (id,waiter) in entry.waiters where waiter.0 <= sequence {
        entry.waiters.removeValue(forKey:id); waiter.1.resume(returning:completion)
      }
      if case let .unconfirmed(error) = receipt.durability { halt(error) }
      else if entry.retiring {
        entries.removeValue(forKey:registration.windowID); order.removeAll {$0 == registration.windowID}
      }
      onCompletion?(completion)
    } catch {
      guard let entry = try? entry(registration) else { return }
      if !storageStage, entry.detaching || entry.sequence != sequence { return }
      if error is CancellationError, entry.sequence != sequence || entry.detaching { return }
      if storageStage && !(error is CancellationError) { halt(error) }
      else if entry.sequence == sequence {
        entry.failure = error; finishWaiters(entry,error:error); entry.onFailure?(error); onFailure?(registration,error)
      }
    }
  }

  private func halt(_ error: any Error) {
    storageFailure = error
    for entry in Array(entries.values) { finishWaiters(entry,error:error); entry.onFailure?(error) }
    onFailure?(nil,error)
  }
}
