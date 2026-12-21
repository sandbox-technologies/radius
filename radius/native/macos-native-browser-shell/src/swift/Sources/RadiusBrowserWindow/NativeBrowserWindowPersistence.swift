import Foundation
import ElectronBrowser
import RadiusSessionPersistence

public enum NativeBrowserPersistenceShutdownPolicy: Sendable {
  case flushAndKeep
  /// Use only after native window-close/beforeunload decisions have succeeded.
  case retireClosedWindow
  case discardPending
}

/// Native lifetime composition; no browser state, timers or renderer adapter.
@MainActor final class NativeBrowserWindowPersistence: NativeSessionSaveSource {
  private weak var window: NativeBrowserWindowSession?
  private let product: any NativeSessionObservedProductSource
  private let coordinator: NativeSessionSaveCoordinator
  private let policy: NativeSessionSurfacePolicy
  private let warnings: NativeBrowserSessionCaptureWarnings
  private let failure: (any Error) -> Void
  private var registration: NativeSessionSaveRegistration?
  private var subscription: NativeSessionProductSubscription?
  private var preparedProduct: NativeSessionProductSnapshot?
  private var stopped = false
  private var discardTask: Task<NativeSessionSaveCompletion?,any Error>?

  var sessionProfileID: NativeBrowserSessionKey { product.sessionProfileID }
  var sessionWindowID: NativeBrowserSessionKey { product.sessionWindowID }
  var sessionOffTheRecord: Bool { product.sessionOffTheRecord }

  init(window: NativeBrowserWindowSession, coordinator: NativeSessionSaveCoordinator,
       product: any NativeSessionObservedProductSource, policy: NativeSessionSurfacePolicy,
       warnings: NativeBrowserSessionCaptureWarnings, failure: @escaping (any Error) -> Void) throws {
    self.window = window; self.coordinator = coordinator; self.product = product
    self.policy = policy; self.warnings = warnings; self.failure = failure
    registration = try coordinator.register(self,onCompletion:{ [weak window] in window?.recordSessionSave($0) },onFailure:failure)
    subscription = product.observeSessionProductChanges { [weak self] in self?.invalidate() }
  }

  func invalidate() {
    guard !stopped, let registration else { return }
    do { try coordinator.invalidate(registration) } catch { failure(error) }
  }

  func isReadyForSessionSave() throws -> Bool {
    guard !stopped, let window else { return false }
    return try window.isReadyForSessionPersistence()
  }

  func prepareSessionSave() async throws -> NativeSessionSaveValue {
    guard !stopped, let window, let shown = window.observation else { throw NativeSessionSaveError.sourceNotCurrent }
    let candidate = try await window.prepareSessionPersistence(from:shown,productSource:product,surfacePolicy:policy,acknowledging:warnings)
    let facts = try product.sessionProductSnapshot(for:candidate.sourceSnapshot)
    guard facts.revision == candidate.productRevision, facts.engineSnapshot == candidate.sourceSnapshot,
          facts.profileID == candidate.profileID, facts.windowID == candidate.windowID,
          !facts.offTheRecord, product.isCurrent(facts) else { throw NativeSessionPersistenceError.staleProductSnapshot }
    preparedProduct = facts
    return .init(candidate:candidate,windowState:product.sessionWindowState,active:product.sessionWindowIsActive)
  }

  func isSessionSaveCurrent(_ value: NativeSessionSaveValue) -> Bool {
    guard !stopped, let window, let preparedProduct,
          window.isSessionPersistenceCurrent(value.candidate), product.isCurrent(preparedProduct),
          preparedProduct.revision == value.candidate.productRevision,
          product.sessionProfileID == value.candidate.profileID, product.sessionWindowID == value.candidate.windowID,
          !product.sessionOffTheRecord, value.windowState == product.sessionWindowState,
          value.active == product.sessionWindowIsActive else { return false }
    return true
  }

  func flush() async throws -> NativeSessionSaveCompletion {
    guard !stopped, let registration else { throw NativeSessionSaveError.stopped }
    return try await coordinator.flush(registration)
  }

  private func stopObserving() {
    stopped = true; subscription?.cancel(); subscription = nil; preparedProduct = nil
  }

  /// Native failure/discard revokes work synchronously, then retains a separate
  /// drain task so it can interrupt a flush without waiting on that same flush.
  func abort() {
    guard discardTask == nil, let registration else { stopObserving(); return }
    stopObserving()
    do { try coordinator.cancelPending(registration) }
    catch NativeSessionSaveError.foreignRegistration { self.registration = nil; return }
    catch { failure(error) }
    discardTask = Task { @MainActor [self] in
      let result = try await coordinator.detach(registration,flushing:false)
      self.registration = nil; return result
    }
  }

  func finish(_ mode: NativeBrowserPersistenceShutdownPolicy) async throws -> NativeSessionSaveCompletion? {
    if mode == .discardPending { abort() }
    if let discardTask { return try await discardTask.value }
    guard let registration else { return nil }
    let result: NativeSessionSaveCompletion?
    switch mode {
    case .flushAndKeep: result = try await coordinator.detach(registration,flushing:true)
    case .retireClosedWindow:
      stopObserving(); result = try await coordinator.retire(registration)
    case .discardPending: return nil
    }
    if let result, case .unconfirmed = result.receipt.durability { return result }
    stopObserving(); self.registration = nil
    return result
  }
}
