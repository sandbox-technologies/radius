import Foundation
import ElectronBrowser

public enum NativeSessionPersistenceError: Error, Equatable, Sendable {
  case privateSession
  case unacknowledgedCaptureWarnings(UInt32)
  case staleProductSnapshot
  case incompleteProductSnapshot
  case invalidProductMetadata
  case invalidMetadataJSON
  case ambiguousMetadataKey
  case nonObjectMetadata
  case limitExceeded
  case invalidSurfaceManifest
}

/// Product-owned facts only: no tab order, selection, group membership or
/// layout. The native product owner publishes this atomically against exactly
/// one shown engine observation. A sidechat binding/draft is not a chat page.
public struct NativeSessionProductSnapshot: Sendable {
  public enum Ownership: Equatable, Sendable { case user, borrowedByAgent, ownedByAgent }
  public enum WorkspaceKind: String, Codable, Sendable { case project, worktree }
  public struct ChatPage: Codable, Sendable {
    public var conversationId: String
    public var scopeId: String?
    public var profileId: String?
    public var projectPath: String?
    public var projectLabel: String?
    public var workspaceKind: WorkspaceKind?
    public var workspaceId: String?
    public var sourceProjectPath: String?
    public var browsingSessionId: String?
    public var persistenceRootPath: String?
    public init(conversationId: String) { self.conversationId = conversationId }
  }
  public struct Tab: Sendable {
    public let webContentsID: Int32
    public let ownership: Ownership
    /// Nil explicitly means no chat-page binding and clears stale saved chat.
    /// No sidechat, drafts, queues or unsent attachments are accepted.
    public let chatPage: ChatPage?
    public init(webContentsID: Int32, ownership: Ownership, chatPage: ChatPage? = nil) {
      self.webContentsID = webContentsID; self.ownership = ownership; self.chatPage = chatPage
    }
  }
  public struct Group: Sendable {
    public struct PersistentPlacement: Codable, Sendable {
      public let sectionRank: Int32
      public let sectionOrder: Int32
      public init(sectionRank: Int32, sectionOrder: Int32) {
        self.sectionRank = sectionRank; self.sectionOrder = sectionOrder
      }
    }
    public enum Kind: String, Codable, Sendable { case user, projectChat = "project-chat", agent }
    public let nativeGroupID: Int32
    public let id: NativeBrowserSessionKey
    public var savedGroupID: NativeBrowserSessionKey?
    public var name: String
    public var kind: Kind
    public var pinned: Bool
    public var managed: Bool
    public var projectID: NativeBrowserSessionKey?
    public var workspaceKind: WorkspaceKind?
    public var createdAt: Double
    public var persistentPlacement: PersistentPlacement?
    public init(nativeGroupID: Int32, id: NativeBrowserSessionKey, name: String,
                kind: Kind, pinned: Bool, managed: Bool, createdAt: Double) {
      self.nativeGroupID = nativeGroupID; self.id = id; self.name = name
      self.kind = kind; self.pinned = pinned; self.managed = managed; self.createdAt = createdAt
    }
  }
  public let engineSnapshot: NativeBrowserSnapshot
  public let revision: UInt64
  public let profileID: NativeBrowserSessionKey
  public let windowID: NativeBrowserSessionKey
  public let offTheRecord: Bool
  public let tabs: [Tab]
  public let groups: [Group]
  public init(engineSnapshot: NativeBrowserSnapshot, revision: UInt64,
              profileID: NativeBrowserSessionKey, windowID: NativeBrowserSessionKey,
              offTheRecord: Bool, tabs: [Tab], groups: [Group]) {
    self.engineSnapshot = engineSnapshot; self.revision = revision
    self.profileID = profileID; self.windowID = windowID; self.offTheRecord = offTheRecord
    self.tabs = tabs; self.groups = groups
  }
}

@MainActor
public protocol NativeSessionProductSource: AnyObject {
  /// Must return an immutable snapshot from the native product owner, not
  /// assemble browser state or resolve sidechat/draft data as tab-page state.
  func sessionProductSnapshot(for engine: NativeBrowserSnapshot) throws -> NativeSessionProductSnapshot
  func isCurrent(_ snapshot: NativeSessionProductSnapshot) -> Bool
}

/// An immutable persistence candidate, never installed as live browser state.
/// Storage must still fence the product revision/window owner and implement
/// explicit durable commit/flush/error policy. This value performs no IO.
public struct NativeSessionPersistenceCandidate: Sendable {
  public let sourceSnapshot: NativeBrowserSnapshot
  public let productRevision: UInt64
  public let profileID: NativeBrowserSessionKey
  public let windowID: NativeBrowserSessionKey
  public let retainedWebContentsIDs: [Int32]
  public let session: NativeBrowserRestorationSession
  public let encodedSession: Data
  public let acknowledgedWarnings: NativeBrowserSessionCaptureWarnings
}
