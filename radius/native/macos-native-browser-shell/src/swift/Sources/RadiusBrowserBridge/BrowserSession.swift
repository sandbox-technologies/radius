import AppKit

/// One window, one native client. The Electron host owns the profile and workspace.
/// Keep this object alive until shutdown; never open another client for the same view.
@MainActor
public final class BrowserSession {
  public let tabs: BrowserTabs
  public let viewport: BrowserViewport
  private let client: NativeBrowserClient
  private var refresh: Task<Void, Never>?
  private var dirty = false
  private var stopped = false
  private let report: (any Error) -> Void

  public convenience init(contentView: NSView, onError: @escaping (any Error) -> Void) throws {
    guard let root = contentView.window?.contentView else { throw BrowserViewError.unattached }
    try self.init(client: NativeBrowserClient(nativeContentView: Unmanaged.passUnretained(root).toOpaque()),
                  root: root, onError: onError)
  }

  init(client: NativeBrowserClient, root: NSView, onError: @escaping (any Error) -> Void) {
    self.client = client
    report = onError
    tabs = BrowserTabs(client: client)
    viewport = BrowserViewport(client: client, root: root, report: onError)
    client.onObservation = { [weak self] result in
      switch result {
      case .success: self?.invalidate()
      case .failure(let error): self?.report(error)
      }
    }
    tabs.changed = { [weak self] in self?.invalidate() }
    tabs.activated = { [weak self] id in self?.viewport.requestFocus(id) }
    invalidate()
  }

  private func invalidate() {
    guard !stopped else { return }
    dirty = true
    guard refresh == nil else { return }
    refresh = Task { [weak self, client] in
      defer { self?.refresh = nil }
      while self?.dirty == true, !Task.isCancelled {
        self?.dirty = false
        do {
          let next = try await client.readWindowObservation()
          guard let self, !self.stopped, !self.dirty else { continue }
          let live = try client.readSnapshot()
          guard live.windowSessionID == next.snapshot.windowSessionID,
                live.modelRevision == next.snapshot.modelRevision,
                live.layoutRevision == next.snapshot.layoutRevision else { continue }
          self.viewport.update(next)
          self.tabs.publish(next)
        } catch {
          if !Task.isCancelled { self?.report(error) }
        }
      }
    }
  }

  public func shutdown() async throws {
    stopped = true
    refresh?.cancel()
    client.onObservation = nil
    tabs.stop()
    viewport.stop()
    try await client.shutdown()
  }
}

@MainActor
public final class BrowserTabs {
  private let client: NativeBrowserClient
  private var observers: [UUID: (NativeBrowserWindowObservation) -> Void] = [:]
  private var current: NativeBrowserWindowObservation?
  fileprivate var changed: (() -> Void)?
  fileprivate var activated: ((Int32) -> Void)?
  fileprivate init(client: NativeBrowserClient) { self.client = client }

  /// Delivers the current snapshot immediately if loaded. Call the returned closure to unsubscribe.
  @discardableResult
  public func observe(_ receive: @escaping (NativeBrowserWindowObservation) -> Void) -> @MainActor () -> Void {
    let id = UUID()
    observers[id] = receive
    if let current { receive(current) }
    return { [weak self] in self?.observers[id] = nil }
  }

  fileprivate func publish(_ next: NativeBrowserWindowObservation) {
    guard current != next else { return }
    current = next
    for id in Array(observers.keys) { observers[id]?(next) }
  }

  fileprivate func stop() {
    changed = nil
    activated = nil
    observers.removeAll()
    current = nil
  }

  /// A post-commit readback failure can still carry an ID. Never replay a create.
  @discardableResult
  public func create(url: URL, active: Bool = true) throws -> Int32 {
    let receipt = try client.create(.init(url: url.absoluteString, active: active), expecting: client.readSnapshot())
    changed?()
    guard let id = receipt.createdWebContentsID else { throw NativeBrowserFailure(receipt.command.status) }
    if active { activated?(id) }
    return id
  }

  /// Pass the displayed snapshot for UI actions; a just-created ID can be used immediately.
  public func activate(_ id: Int32, from shown: NativeBrowserWindowObservation? = nil) throws {
    let snapshot = try shown?.snapshot ?? client.readSnapshot()
    let receipt = try client.activate(id, expecting: snapshot)
    changed?()
    guard receipt.succeeded else { throw NativeBrowserFailure(receipt.status) }
    activated?(id)
  }
}

extension NativeBrowserClient {
  public func create(_ options: NativeBrowserCreateOptions, after id: Int32? = nil,
                     expecting snapshot: NativeBrowserSnapshot) throws -> NativeBrowserCreationOutcome {
    try execute(creation(options, after: id, expecting: snapshot))
  }

  public func activate(_ id: Int32, expecting snapshot: NativeBrowserSnapshot) throws -> NativeBrowserCommandOutcome {
    try execute(activation(of: id, expecting: snapshot))
  }

  /// For custom AppKit layouts. Never replace the displayed model fence with a fresh one.
  public func present(_ panes: [NativeBrowserViewport], from shown: NativeBrowserWindowObservation) throws -> NativeBrowserViewportOutcome {
    try execute(presentation(panes, expecting: shown.snapshot, viewportState: readViewportSnapshot()))
  }
}
