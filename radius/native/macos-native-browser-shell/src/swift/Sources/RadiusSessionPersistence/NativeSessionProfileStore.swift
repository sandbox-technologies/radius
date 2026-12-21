import Darwin
import Dispatch
import Foundation
import ElectronBrowser

/// Opt-in native owner of the existing BrowserTabSession.json file.
/// Compose ONLY after application lifecycle has withdrawn every legacy JS
/// writer for this profile. The advisory lock serializes cooperating native
/// stores; it is not a security boundary or a lock obeyed by the old JS store.
/// This service discovers no profiles and is not enabled by the current shell.
public final class NativeSessionProfileStore: Sendable {
  private let profileID: NativeBrowserSessionKey
  private let directoryURL: URL
  private let owner = UUID()
  private let queue: DispatchQueue
  private let hooks: NativeSessionStoreHooks

  public convenience init(profileID: NativeBrowserSessionKey, directory: URL, offTheRecord: Bool) throws {
    try self.init(profileID:profileID,directory:directory,offTheRecord:offTheRecord,hooks:.init())
  }
  init(profileID: NativeBrowserSessionKey, directory: URL, offTheRecord: Bool, hooks: NativeSessionStoreHooks) throws {
    guard !offTheRecord else { throw NativeSessionStoreError.privateSession }
    guard !profileID.value.isEmpty, !profileID.value.utf8.contains(0), directory.isFileURL,
          !directory.path.utf8.contains(0) else { throw NativeSessionStoreError.invalidPath }
    self.profileID = profileID; directoryURL = directory; self.hooks = hooks
    queue = DispatchQueue(label:"dev.radius.native-session-io."+UUID().uuidString,qos:.utility)
  }

  /// Read-only: does not create the directory, a lock file, or a recovery file.
  /// Corrupt/unknown/unsafe input is an error, never treated as a missing store.
  public func read() async throws -> NativeSessionStoreRead {
    try await perform { [self] cancellation in
      let directory = try NativeSessionFileIO.directory(directoryURL); defer { Darwin.close(directory) }
      let file = try NativeSessionFileIO.read(directory,cancellation:cancellation)
      let result = try snapshot(file,directory:NativeSessionFileIO.directoryIdentity(directory))
      try NativeSessionFileIO.verifyDirectory(directory,path:directoryURL)
      try cancellation.check(); return result
    }
  }

  public func upsert(_ candidate: NativeSessionPersistenceCandidate, replacing revision: NativeSessionStoreRevision,
                     updatedAt: Double, windowState: NativeSessionStoredWindowState?, active: Bool) async throws -> NativeSessionStoreReceipt {
    guard candidate.profileID == profileID else { throw NativeSessionStoreError.wrongProfile }
    return try await mutate(revision:revision) { document in
      if candidate.session.tabs.isEmpty && (candidate.session.groups ?? []).isEmpty { return (nil,.skippedEmpty) }
      return (try document.upserting(candidate,updatedAt:updatedAt,windowState:windowState,active:active),.upserted)
    }
  }

  /// Explicit lifecycle retirement, separate from an empty autosave. Removing
  /// the last window unlinks the existing file and synchronizes the directory.
  public func removeWindow(_ id: NativeBrowserSessionKey, replacing revision: NativeSessionStoreRevision) async throws -> NativeSessionStoreReceipt {
    try await mutate(revision:revision) { (try $0.removing(id),.removed) }
  }

  private func snapshot(_ file: NativeSessionFileIO.File?, directory: NativeSessionDirectoryIdentity) throws -> NativeSessionStoreRead {
    .init(revision:.init(owner:owner,directory:directory,digest:file?.digest,identity:file?.identity),
      profile:try file.map {try NativeSessionStoreDocument($0.data).profile})
  }
  private func matches(_ file: NativeSessionFileIO.File?, _ revision: NativeSessionStoreRevision) -> Bool {
    file?.digest == revision.digest && file?.identity == revision.identity
  }

  private func mutate(revision: NativeSessionStoreRevision,
                      edit: @escaping @Sendable (NativeSessionStoreDocument) throws -> (Data?,NativeSessionStoreReceipt.Change)) async throws -> NativeSessionStoreReceipt {
    guard revision.owner == owner else { throw NativeSessionStoreError.wrongStore }
    guard revision.usable else { throw NativeSessionStoreError.staleRead }
    return try await perform { [self] cancellation in
      try cancellation.check()
      let directory = try NativeSessionFileIO.directory(directoryURL); defer { Darwin.close(directory) }
      let directoryIdentity = try NativeSessionFileIO.directoryIdentity(directory)
      guard directoryIdentity == revision.directory else { throw NativeSessionStoreError.staleRead }
      let lock = try NativeSessionFileIO.lock(directory); defer { Darwin.close(lock) }
      try hooks.reached?(.locked); try cancellation.check()
      let previous = try NativeSessionFileIO.read(directory,cancellation:cancellation)
      guard matches(previous,revision) else { throw NativeSessionStoreError.staleRead }
      let document = try NativeSessionStoreDocument(previous?.data)
      let (data,change) = try edit(document)
      if change == .skippedEmpty { return .init(read:try snapshot(previous,directory:directoryIdentity),change:change,durability:.unchanged) }
      let temporary = ".BrowserTabSession.native."+UUID().uuidString+".tmp"
      var fd: Int32 = -1, tempExists = false
      defer {
        if fd >= 0 { Darwin.close(fd) }
        if tempExists { _ = unlinkat(directory,temporary,0) }
      }
      if let data {
        fd = openat(directory,temporary,O_RDWR|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,mode_t(0o600))
        guard fd >= 0 else { throw NativeSessionFileIO.error("create-temporary") }
        tempExists = true
        try hooks.reached?(.temporaryCreated)
        try NativeSessionFileIO.write(data,fd:fd,cancellation:cancellation)
        try hooks.reached?(.written)
      } else {
        fd = openat(directory,NativeSessionFileIO.filename,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC)
        guard fd >= 0 else { throw NativeSessionFileIO.error("open-removal") }
        guard NativeSessionFileIO.identity(try NativeSessionFileIO.regular(fd)) == previous?.identity else { throw NativeSessionStoreError.staleRead }
      }
      try NativeSessionFileIO.fullSync(fd); try hooks.reached?(.fileSynchronized)
      try hooks.reached?(.beforeCommit); try cancellation.check()
      try NativeSessionFileIO.verifyDirectory(directory,path:directoryURL)
      guard matches(try NativeSessionFileIO.read(directory,cancellation:cancellation),revision) else { throw NativeSessionStoreError.staleRead }
      // Cancellation after this linearization point cannot retract a commit.
      // No lock is held on the main actor and no await splits the transaction.
      try cancellation.beginCommit()
      if data != nil {
        guard renameat(directory,temporary,directory,NativeSessionFileIO.filename) == 0 else { throw NativeSessionFileIO.error("rename") }
        tempExists = false
      } else {
        guard unlinkat(directory,NativeSessionFileIO.filename,0) == 0 else { throw NativeSessionFileIO.error("unlink") }
      }
      // From here onward, failures must retain the commit receipt. Never
      // delete the new file or throw a misleading pre-commit cancellation.
      let committed: NativeSessionFileIO.File?
      if let data {
        // fstat is normally infallible for this owned open descriptor. If it
        // fails, retain data with an unusable revision: a fresh read is required.
        let identity = (try? NativeSessionFileIO.regular(fd)).map(NativeSessionFileIO.identity)
        guard let identity else {
          return .init(read:.init(revision:.init(owner:owner,directory:directoryIdentity,digest:nil,identity:nil,usable:false),profile:try NativeSessionStoreDocument(data).profile),
            change:change,durability:.unconfirmed(.io(operation:"stat-committed",code:errno)))
        }
        committed = .init(data:data,identity:identity)
      } else { committed = nil }
      let result = try snapshot(committed,directory:directoryIdentity)
      do {
        try hooks.reached?(.committed)
        try NativeSessionFileIO.syncDirectory(directory); try hooks.reached?(.directorySynchronized)
        // The second full sync follows directory synchronization, requesting
        // that metadata writes queued by the rename/unlink reach the device.
        try NativeSessionFileIO.fullSync(fd)
        try NativeSessionFileIO.verifyDirectory(directory,path:directoryURL)
        guard matches(try NativeSessionFileIO.read(directory,cancellation:cancellation),result.revision) else { throw NativeSessionStoreError.staleRead }
        return .init(read:result,change:change,durability:.confirmed)
      } catch {
        return .init(read:result,change:change,durability:.unconfirmed(error as? NativeSessionStoreError ?? .io(operation:"post-commit",code:EIO)))
      }
    }
  }

  private func perform<T: Sendable>(_ body: @escaping @Sendable (NativeSessionStoreCancellation) throws -> T) async throws -> T {
    let cancellation = NativeSessionStoreCancellation()
    return try await withTaskCancellationHandler {
      if Task.isCancelled { cancellation.cancel() }
      return try await withCheckedThrowingContinuation { continuation in
        queue.async {
          do { continuation.resume(returning:try body(cancellation)) }
          catch { continuation.resume(throwing:error) }
        }
      }
    } onCancel: { cancellation.cancel() }
  }
}
