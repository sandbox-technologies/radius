import Foundation
import ElectronBrowser

public enum NativeSessionSaveError: Error, Equatable, Sendable {
  case stopped, foreignRegistration, duplicateWindow, privateSession
  case wrongIdentity, sourceNotCurrent, sequenceExhausted, storageNeedsRecovery
}

/// Native product/window facts accompanying one already prepared capture.
public struct NativeSessionSaveValue: Sendable {
  public let candidate: NativeSessionPersistenceCandidate
  public let windowState: NativeSessionStoredWindowState?
  public let active: Bool
  public init(candidate: NativeSessionPersistenceCandidate, windowState: NativeSessionStoredWindowState?, active: Bool) {
    self.candidate = candidate; self.windowState = windowState; self.active = active
  }
}

/// The native window/product owner supplies captures and invalidates its
/// registration synchronously when those facts change. No renderer adapter.
@MainActor public protocol NativeSessionSaveSource: AnyObject {
  var sessionProfileID: NativeBrowserSessionKey { get }
  var sessionWindowID: NativeBrowserSessionKey { get }
  var sessionOffTheRecord: Bool { get }
  /// False parks work until a real native/product invalidation, without polling.
  func isReadyForSessionSave() throws -> Bool
  func prepareSessionSave() async throws -> NativeSessionSaveValue
  func isSessionSaveCurrent(_ value: NativeSessionSaveValue) -> Bool
}

public struct NativeSessionSaveRegistration: Hashable, Sendable {
  let owner: UUID, id: UUID
  public let windowID: NativeBrowserSessionKey
}

public struct NativeSessionSaveCompletion: Sendable {
  public let registration: NativeSessionSaveRegistration
  public let sequence: UInt64
  public let receipt: NativeSessionSaveReceipt
}

/// Queue acknowledgements retain identity and durability, not one historical
/// copy of the entire profile per window. Read startup values from the store.
public struct NativeSessionSaveReceipt: Sendable {
  public let revision: NativeSessionStoreRevision
  public let change: NativeSessionStoreReceipt.Change
  public let durability: NativeSessionStoreReceipt.Durability
}

struct NativeSessionSaveStoreState: Sendable {
  let revision: NativeSessionStoreRevision
  let windowIDs: Set<NativeBrowserSessionKey>
  init(_ read: NativeSessionStoreRead) {
    revision = read.revision; windowIDs = Set(read.profile?.windows.map(\.id) ?? [])
  }
}
struct NativeSessionSaveWriteResult: Sendable {
  let receipt: NativeSessionSaveReceipt
  let state: NativeSessionSaveStoreState
  init(_ receipt: NativeSessionStoreReceipt) {
    self.receipt = .init(revision:receipt.read.revision,change:receipt.change,durability:receipt.durability)
    state = .init(receipt.read)
  }
}

// Injectable IO seam for deterministic queue tests. Production uses the real
// profile store, with its cancellation/commit distinction intact.
protocol NativeSessionSaveStorage: Sendable {
  func readSaveState() async throws -> NativeSessionSaveStoreState
  func saveCandidate(_ candidate: NativeSessionPersistenceCandidate, replacing revision: NativeSessionStoreRevision,
              updatedAt: Double, windowState: NativeSessionStoredWindowState?, active: Bool) async throws -> NativeSessionSaveWriteResult
  func retireWindow(_ id: NativeBrowserSessionKey, replacing revision: NativeSessionStoreRevision) async throws -> NativeSessionSaveWriteResult
}
extension NativeSessionProfileStore: NativeSessionSaveStorage {
  func readSaveState() async throws -> NativeSessionSaveStoreState {
    try await saveWorker { try await NativeSessionSaveStoreState(self.read()) }
  }
  func saveCandidate(_ candidate: NativeSessionPersistenceCandidate, replacing revision: NativeSessionStoreRevision,
              updatedAt: Double, windowState: NativeSessionStoredWindowState?, active: Bool) async throws -> NativeSessionSaveWriteResult {
    try await saveWorker { try await NativeSessionSaveWriteResult(self.upsert(candidate,replacing:revision,updatedAt:updatedAt,windowState:windowState,active:active)) }
  }
  func retireWindow(_ id: NativeBrowserSessionKey, replacing revision: NativeSessionStoreRevision) async throws -> NativeSessionSaveWriteResult {
    try await saveWorker { try await NativeSessionSaveWriteResult(self.removeWindow(id,replacing:revision)) }
  }
  // Drop/convert potentially large decoded profiles on a utility worker, not
  // MainActor. Cancellation is forwarded, but a committed receipt is retained.
  private func saveWorker<T: Sendable>(_ body: @escaping @Sendable () async throws -> T) async throws -> T {
    let task = Task.detached(priority:.utility,operation:body)
    return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
  }
}

@MainActor struct NativeSessionSaveClock {
  let now: () -> Duration
  let sleep: (Duration) async throws -> Void
  let timestamp: () -> Double
  static func continuous() -> Self {
    let clock = ContinuousClock(), origin = ContinuousClock.now
    return .init(now:{ origin.duration(to:clock.now) },sleep:{ try await clock.sleep(for:$0) },
      timestamp:{ Date().timeIntervalSince1970 * 1000 })
  }
}
