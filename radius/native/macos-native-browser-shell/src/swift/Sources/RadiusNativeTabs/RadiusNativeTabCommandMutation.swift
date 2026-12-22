import ElectronBrowser
import RadiusBrowserWindow

/// A menu/keyboard command with its original observation. Browser placement,
/// split expansion, ungrouping, selection and beforeunload stay in the fork.
/// Unsupported product commands are not silently consumed by this dispatcher.
struct RadiusNativeTabCommandMutation: Sendable {
  enum Operation: Equatable, Sendable { case pin(Bool), close }
  let operation: Operation
  let webContentsID: Int32
  let observation: NativeBrowserWindowObservation

  init?(_ intent: RadiusNativeShellIntent, from shown: NativeBrowserWindowObservation) throws {
    guard case .tabCommand(let tabID, let command, _) = intent else { return nil }
    switch command {
    case .pin: operation = .pin(true)
    case .unpin: operation = .pin(false)
    case .close: operation = .close
    default: return nil
    }
    guard let id = Int32(exactly: tabID), id > 0,
      shown.catalog.tabs.filter({ $0.webContentsID == id }).count == 1 else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    webContentsID = id
    observation = shown
  }

  @MainActor func execute(in session: NativeBrowserWindowSession) async throws -> NativeBrowserCommandOutcome {
    switch operation {
    case .pin(let pinned):
      // No Swift-computed index and no optimistic pin/order mutation.
      return try session.setPinned(webContentsID, pinned: pinned, from: observation)
    case .close:
      return try await session.closeTab(webContentsID, from: observation)
    }
  }
}
