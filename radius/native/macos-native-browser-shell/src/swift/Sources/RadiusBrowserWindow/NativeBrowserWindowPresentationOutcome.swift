import ElectronBrowser

/// A geometry update is not a user command. Only a fresh, nonmutating rejection
/// proving that the native model advanced may be replaced by newly projected
/// geometry. Never reuse this policy for focus, navigation or tab mutations.
public struct NativeBrowserWindowPresentationOutcome: Sendable {
  public let receipt: NativeBrowserViewportOutcome
  public let superseded: Bool
  public var succeeded: Bool { receipt.succeeded }

  init(receipt: NativeBrowserViewportOutcome, shown: NativeBrowserSnapshot) {
    self.receipt = receipt
    let command = receipt.command
    if command.isStaleRevision,
       !command.changed, !command.replayed, receipt.viewport?.ownsLease == true,
       let current = command.snapshot,
       current.windowSessionID == shown.windowSessionID,
       current.modelRevision >= shown.modelRevision,
       current.layoutRevision >= shown.layoutRevision,
       current.modelRevision > shown.modelRevision || current.layoutRevision > shown.layoutRevision {
      superseded = true
    } else {
      superseded = false
    }
  }
}
