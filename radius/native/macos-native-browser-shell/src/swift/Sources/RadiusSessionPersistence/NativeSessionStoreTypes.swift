import Foundation
import ElectronBrowser

public enum NativeSessionStoreError: Error, Equatable, Sendable {
  case privateSession, wrongProfile, wrongStore, staleRead, busy
  case invalidPath, unsafeFile, invalidDocument, unsupportedVersion, limitExceeded
  case emptyWindow, missingWindow
  case io(operation: String, code: Int32)
}

public struct NativeSessionStoredWindowState: Codable, Equatable, Sendable {
  public struct Bounds: Codable, Equatable, Sendable {
    public let x: Double, y: Double, width: Double, height: Double
    public init(x: Double, y: Double, width: Double, height: Double) {
      self.x = x; self.y = y; self.width = width; self.height = height
    }
  }
  public let bounds: Bounds
  public let maximized: Bool?, fullscreen: Bool?
  public init(bounds: Bounds, maximized: Bool? = nil, fullscreen: Bool? = nil) {
    self.bounds = bounds; self.maximized = maximized; self.fullscreen = fullscreen
  }
  func validate() throws {
    guard [bounds.x,bounds.y,bounds.width,bounds.height].allSatisfy(\.isFinite),
          bounds.width > 0, bounds.height > 0 else { throw NativeSessionStoreError.invalidDocument }
  }
}

/// Existing BrowserTabSession.json version-3 shape, not the bridge envelope.
/// Values are saved data; restoring still requires the native bridge/parser.
public struct NativeSessionStoredWindow: Sendable {
  public let id: NativeBrowserSessionKey
  public let updatedAt: Double
  public let session: NativeBrowserRestorationSession
  public let windowState: NativeSessionStoredWindowState?
}

public struct NativeSessionStoredProfile: Sendable {
  public let windows: [NativeSessionStoredWindow]
  public let lastActiveWindowID: NativeBrowserSessionKey?
  public var startupWindows: [NativeSessionStoredWindow] {
    windows.enumerated().sorted { left, right in
      if let active = lastActiveWindowID {
        if left.element.id == active && right.element.id != active { return false }
        if right.element.id == active && left.element.id != active { return true }
      }
      if left.element.updatedAt != right.element.updatedAt { return left.element.updatedAt < right.element.updatedAt }
      return left.offset < right.offset
    }.map(\.element)
  }
}

/// Compare-and-swap token, minted by read/commit for this exact store instance.
/// A usable nil digest means an absent file, not an unreadable/corrupt file.
public struct NativeSessionStoreRevision: Equatable, Sendable {
  let owner: UUID
  let directory: NativeSessionDirectoryIdentity
  let digest: Data?
  let identity: NativeSessionFileIdentity?
  let usable: Bool
  init(owner: UUID, directory: NativeSessionDirectoryIdentity, digest: Data?, identity: NativeSessionFileIdentity?, usable: Bool = true) {
    self.owner = owner; self.directory = directory; self.digest = digest; self.identity = identity; self.usable = usable
  }
}

public struct NativeSessionStoreRead: Sendable {
  public let revision: NativeSessionStoreRevision
  public let profile: NativeSessionStoredProfile?
}

public struct NativeSessionStoreReceipt: Sendable {
  public enum Change: Equatable, Sendable { case upserted, removed, skippedEmpty, alreadyAbsent }
  public enum Durability: Equatable, Sendable {
    case unchanged
    case confirmed
    /// Rename/unlink committed, but final synchronization failed. Never retry
    /// under the old revision or report this as an uncommitted operation.
    case unconfirmed(NativeSessionStoreError)
  }
  public let read: NativeSessionStoreRead
  public let change: Change
  public let durability: Durability
}

/// Internal deterministic failure seam. Production uses no hooks, sleeps,
/// fault environment variables or process-global mutable state.
enum NativeSessionStorePoint: Sendable {
  case locked, temporaryCreated, written, fileSynchronized, beforeCommit
  case committed, directorySynchronized
}
struct NativeSessionStoreHooks: Sendable {
  var reached: (@Sendable (NativeSessionStorePoint) throws -> Void)?
}

struct NativeSessionFileIdentity: Equatable, Sendable {
  let device: Int32, inode: UInt64, size: Int64
  let modifiedSeconds: Int, modifiedNanos: Int, changedSeconds: Int, changedNanos: Int
}

struct NativeSessionDirectoryIdentity: Equatable, Sendable {
  let device: Int32, inode: UInt64
}
