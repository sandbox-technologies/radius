import Foundation
import ElectronBrowser

/// Native product/lifecycle facts used by an attached window save source.
/// Implementations must notify synchronously when identity/private state,
/// product annotations, window geometry or active-window ownership changes.
/// A renderer subscription or an optional missing observer is not a producer.
@MainActor public protocol NativeSessionObservedProductSource: NativeSessionProductSource {
  var sessionProfileID: NativeBrowserSessionKey { get }
  var sessionWindowID: NativeBrowserSessionKey { get }
  var sessionOffTheRecord: Bool { get }
  var sessionWindowState: NativeSessionStoredWindowState? { get }
  var sessionWindowIsActive: Bool { get }
  func observeSessionProductChanges(_ changed: @escaping @MainActor () -> Void) -> NativeSessionProductSubscription
}

/// The window attachment explicitly cancels before teardown; repeated cancel
/// is harmless. This does not use a process-global observer registry.
@MainActor public final class NativeSessionProductSubscription {
  private var removal: (() -> Void)?
  public init(cancel: @escaping @MainActor () -> Void) { removal = cancel }
  public func cancel() { let remove = removal; removal = nil; remove?() }
}
