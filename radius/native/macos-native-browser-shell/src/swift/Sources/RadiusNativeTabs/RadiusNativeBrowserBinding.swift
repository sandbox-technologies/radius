import AppKit
import RadiusBrowserBridge
import RadiusBrowserWindow
import RadiusSessionPersistence

/// Opt-in native ownership of the existing AppKit shell. This is not the product
/// default: unresolved product actions require an explicit typed handler. There
/// is no JSON delivery, hidden renderer command path or synthesized tab model.
@MainActor
public final class RadiusNativeBrowserBinding {
  public typealias ProductIntentHandler = @MainActor (RadiusNativeShellIntent,
    RadiusNativeShellIntentEnvelope, NativeBrowserWindowObservation) async throws -> Void
  public typealias NewTabOptions = @MainActor (RadiusNativeNewTabDestination,
    NativeBrowserWindowObservation) throws -> RadiusNativeNewTabContent

  public private(set) var presentedObservation: NativeBrowserWindowObservation?
  public var presentation: RadiusNativeBrowserShellState? { controller?.state }
  /// Read-only presentation diagnostics; never drives browser state or motion.
  public var paneInsertionStatistics: [String: Int] { controller?.debugPaneInsertionStats ?? [:] }
  public var paneInsertionFailure: String? { controller?.debugPaneInsertionFailure }
  public var paneInsertionSampleWidths: [Double] { controller?.debugPaneInsertionWidths ?? [] }
  public var lastSessionSaveCompletion: NativeSessionSaveCompletion? { session.lastPersistenceCompletion }
  public var onPresentation: ((RadiusNativeBrowserShellState, NativeBrowserWindowObservation) -> Void)?
  public var onViewports: (([NativeBrowserViewport], NativeBrowserViewportOutcome) -> Void)?
  /// Diagnostic receipt with exact shown inputs; does not replace observations.
  public var onGroupMove: ((Int32, Int32?, Int32, NativeBrowserWindowObservation, NativeBrowserCommandOutcome) -> Void)?

  private let session: NativeBrowserWindowSession
  private weak var sourceView: NSView?
  private var product: RadiusNativeBrowserProductPresentation
  private let preferences: UserDefaults
  private let newTabOptions: NewTabOptions
  private let productIntent: ProductIntentHandler
  private let hoverServices: RadiusNativeHoverServices
  private let onError: (any Error) -> Void
  private(set) var controller: RadiusNativeBrowserShellController?
  private var started = false
  private var stopped = false
  private var revision = 0
  private var pending: NativeBrowserWindowObservation?
  private var projectionTask: Task<Void, Never>?
  private var projectionWorker: Task<RadiusNativeBrowserShellState, any Error>?
  private var commands: [String: Task<Void, Never>] = [:]
  private var shutdownTask: Task<Void, any Error>?
  private lazy var hover = RadiusNativeHoverController(services: .init(
    prepare: hoverServices.prepare,
    perform: { [weak self] action, context in
      guard let self, !self.stopped else { throw RadiusNativeBrowserBindingError.stopped }
      if case .setPinned(let pinned) = action {
        let result = try self.session.setPinned(context.tabID, pinned: pinned, from: context.observation)
        guard result.succeeded else { throw RadiusNativeBrowserBindingError.commandFailed(result.status) }
      } else {
        try await self.hoverServices.perform(action, context)
      }
    }),
    isCurrent: { [weak self] source in
      guard let self, !self.stopped,
        self.presentedObservation == source.context.observation,
        self.session.observation == source.context.observation,
        self.controller?.nativeHoverAnchor(for: source.context.tabID) == source.anchor else { return false }
      return true
    }, show: { [weak self] id, request, events in
      self?.controller?.showTabHoverCard(promptId: id, request: request, eventHandler: events) ?? false
    }, dismiss: { [weak self] id in _ = self?.controller?.hideTabHoverCard(promptId: id) },
    report: { [weak self] source, error in self?.finish(source.envelope, error: error) })

  public convenience init(
    nativeContentView: UnsafeMutableRawPointer,
    product: RadiusNativeBrowserProductPresentation, preferences: UserDefaults,
    newTabOptions: @escaping NewTabOptions,
    productIntent: @escaping ProductIntentHandler,
    hoverServices: RadiusNativeHoverServices,
    confirmClose: @escaping @MainActor @Sendable (NativeBrowserBeforeUnloadPrompt) async -> Bool,
    resolveNavigation: @escaping @MainActor @Sendable (NativeBrowserNavigationDecision) async throws -> NativeBrowserNavigationDecisionAnswer,
    onDecisionCompletion: @escaping @MainActor @Sendable (NativeBrowserNavigationDecisionCompletion) -> Void,
    onDecisionFailure: @escaping @MainActor @Sendable (UInt64, any Error) -> Void,
    onError: @escaping (any Error) -> Void
  ) throws {
    let view = Unmanaged<NSView>.fromOpaque(nativeContentView).takeUnretainedValue()
    guard view.window?.contentView != nil else { throw RadiusNativeBrowserBindingError.notAttached }
    let session = try NativeBrowserWindowSession(nativeContentView: nativeContentView,
      confirmClose: confirmClose, resolveNavigation: resolveNavigation,
      onDecisionCompletion: onDecisionCompletion, onDecisionFailure: onDecisionFailure)
    self.init(sourceView: view, session: session, product: product, preferences: preferences,
      newTabOptions: newTabOptions, productIntent: productIntent, hoverServices: hoverServices, onError: onError)
  }

  // Ownership-transfer seam for conformance tests. Production derives the
  // engine owner and AppKit source from the same native view above.
  init(sourceView: NSView, session: NativeBrowserWindowSession,
       product: RadiusNativeBrowserProductPresentation, preferences: UserDefaults,
       newTabOptions: @escaping NewTabOptions, productIntent: @escaping ProductIntentHandler,
       hoverServices: RadiusNativeHoverServices,
       onError: @escaping (any Error) -> Void) {
    self.sourceView = sourceView; self.session = session; self.product = product
    self.preferences = preferences; self.newTabOptions = newTabOptions
    self.productIntent = productIntent; self.onError = onError
    self.hoverServices = hoverServices
  }

  public func start() throws {
    guard !started, !stopped, session.phase == .ready, sourceView?.window?.contentView != nil else {
      throw RadiusNativeBrowserBindingError.notAttached
    }
    started = true
    session.onObservation = { [weak self] result in
      guard let self, !self.stopped else { return }
      switch result {
      case .success(let observation): self.schedule(observation)
      case .failure(let error):
        self.onError(error)
        if self.session.phase == .stopping || self.session.phase == .stopped {
          Task { @MainActor [self] in
            do { try await self.shutdown() } catch { self.onError(error) }
          }
        }
      }
    }
    try session.start()
  }

  public func updateProductPresentation(_ value: RadiusNativeBrowserProductPresentation) throws {
    guard !stopped else { throw RadiusNativeBrowserBindingError.stopped }
    guard value.shell.shellId == product.shell.shellId else {
      throw RadiusNativeBrowserBindingError.invalidPresentation("Cannot change a window's shell identity")
    }
    product = value
    if let observation = session.observation { schedule(observation) }
  }

  /// Native menu/keyboard entry point. The existing AppKit sheet retains the
  /// opening presentation fence; submitting after a state change cannot
  /// silently target a newer group observation.
  public func presentGroupRename(_ key: String, from shown: NativeBrowserWindowObservation) throws {
    guard !stopped, presentedObservation == shown else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    _ = try RadiusNativeGroupIdentity.resolve(key,shown:shown,groupIDs:product.groupIDs)
    guard controller?.presentRenameGroup(groupId:key) == true else {
      throw RadiusNativeBrowserBindingError.notAttached
    }
  }

  /// Native command-composition entry point; no optimistic group is installed.
  /// The next authoritative observation supplies the group's exact identity.
  public func createGroup(containing ids: [Int32], properties: NativeBrowserGroupProperties = .init(),
                          at index: Int32? = nil, from shown: NativeBrowserWindowObservation) throws -> NativeBrowserGroupCreationOutcome {
    guard !stopped, presentedObservation == shown else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    return try session.createGroup(ids,properties:properties,at:index,from:shown)
  }

  /// Foreground native new-tab composition. The content provider receives the
  /// shown group/product identity; the engine owns placement and membership.
  public func createTab(inGroup key: String? = nil,
                        from shown: NativeBrowserWindowObservation) throws -> NativeBrowserCreationOutcome {
    guard !stopped, presentedObservation == shown else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    let destination = try RadiusNativeNewTabDestination.resolve(groupKey:key,
      shown:shown,groupIDs:product.groupIDs)
    let content = try newTabOptions(destination,shown)
    return try session.create(destination.creationOptions(content:content),from:shown)
  }

  /// New Tab to Right never inherits the source's membership or opener. Swift
  /// carries identity only; the fork resolves whole-group/split/pin boundaries.
  public func createTab(after id: Int32,
                        from shown: NativeBrowserWindowObservation) throws -> NativeBrowserCreationOutcome {
    guard !stopped, presentedObservation == shown else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    let destination = try RadiusNativeNewTabDestination.resolve(after:id,shown:shown)
    let content = try newTabOptions(destination,shown)
    return try session.create(destination.creationOptions(content:content),after:id,from:shown)
  }

  /// Native Duplicate menu/composition entry point. No product content provider
  /// or current-URL recreation is involved; clone semantics stay in Chromium.
  public func duplicateTab(_ id: Int32, from shown: NativeBrowserWindowObservation) throws -> NativeBrowserCreationOutcome {
    guard !stopped, presentedObservation == shown else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    guard id > 0, shown.catalog.tabs.filter({ $0.webContentsID == id }).count == 1 else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    return try session.duplicate(id, from: shown)
  }

  public func captureSession(from shown: NativeBrowserWindowObservation) async throws -> NativeBrowserSessionCapture {
    guard !stopped, presentedObservation == shown else { throw RadiusNativeBrowserBindingError.stalePresentation }
    let captured = try await session.captureSession(from: shown)
    guard !stopped, presentedObservation == shown else { throw RadiusNativeBrowserBindingError.stalePresentation }
    return captured
  }

  /// Explicit native profile/product ownership; never a renderer save adapter.
  public func configureSessionPersistence(coordinator: NativeSessionSaveCoordinator,
      productSource: any NativeSessionObservedProductSource, surfacePolicy: NativeSessionSurfacePolicy,
      acknowledging warnings: NativeBrowserSessionCaptureWarnings = []) throws {
    guard !stopped else { throw RadiusNativeBrowserBindingError.stopped }
    try session.configurePersistence(coordinator:coordinator,productSource:productSource,surfacePolicy:surfacePolicy,
      acknowledging:warnings,onFailure:{ @MainActor [weak self] error in self?.onError(error) })
  }

  public func flushSessionPersistence() async throws -> NativeSessionSaveCompletion {
    guard !stopped else { throw RadiusNativeBrowserBindingError.stopped }
    return try await session.flushPersistence()
  }

  public func prepareSessionPersistence(
    from shown: NativeBrowserWindowObservation, productSource: any NativeSessionProductSource,
    surfacePolicy: NativeSessionSurfacePolicy,
    acknowledging warnings: NativeBrowserSessionCaptureWarnings = []
  ) async throws -> NativeSessionPersistenceCandidate {
    guard !stopped, presentedObservation == shown else { throw RadiusNativeBrowserBindingError.stalePresentation }
    let candidate = try await session.prepareSessionPersistence(from: shown, productSource: productSource,
      surfacePolicy: surfacePolicy, acknowledging: warnings)
    guard !stopped, presentedObservation == shown else { throw RadiusNativeBrowserBindingError.stalePresentation }
    return candidate
  }

  /// Explicit saved-session composition. Persistence/bootstrap policy remains
  /// with the native product; this never infers saved state from the sidebar.
  public func restoreSession(_ saved: NativeBrowserRestorationSession,
                             options: NativeBrowserRestorationOptions = .init(),
                             from shown: NativeBrowserWindowObservation) async throws -> NativeBrowserRestorationOutcome {
    guard !stopped, presentedObservation == shown else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    return try await session.restore(saved, options: options, from: shown)
  }

  private func schedule(_ observation: NativeBrowserWindowObservation) {
    guard !stopped else { return }
    guard revision < Int.max else {
      onError(RadiusNativeBrowserBindingError.invalidPresentation("Presentation sequence exhausted")); return
    }
    revision += 1
    pending = observation
    guard projectionTask == nil else { return }
    projectionTask = Task { @MainActor [weak self] in await self?.project() }
  }

  private func project() async {
    defer { projectionTask = nil; projectionWorker = nil }
    while let observation = pending, !stopped, !Task.isCancelled {
      pending = nil
      let product = self.product, revision = self.revision
      let worker = Task.detached(priority: .userInitiated) {
        try RadiusNativeBrowserProjection.make(observation, product: product, revision: revision)
      }
      projectionWorker = worker
      do {
        let state = try await worker.value
        guard !stopped, !Task.isCancelled else { return }
        // A queued update supersedes this projection; it is not installed even
        // transiently. No idle timer, extra native capture or decoder fanout.
        guard pending == nil, session.observation == observation else { continue }
        guard let sourceView, sourceView.window?.contentView != nil else {
          throw RadiusNativeBrowserBindingError.notAttached
        }
        presentedObservation = observation
        if let controller { controller.update(state: state) }
        else {
          let controller = RadiusNativeBrowserShellController(sourceView: sourceView, state: state,
            intentDelivery: .native { [weak self] intent, envelope in self?.receive(intent, envelope: envelope) },
            geometryHandler: { [weak self] geometry in self?.present(geometry) },
            sidebarPreferenceStore: .init(defaults: preferences))
          self.controller = controller
          controller.onNativeHoverInvalidated = { [weak self] in self?.hover.hide() }
          guard controller.attach() else {
            self.controller = nil; presentedObservation = nil
            throw RadiusNativeBrowserBindingError.notAttached
          }
        }
        if let tabID = hover.targetID { hover.refresh(try? hoverSource(tabID)) }
        onPresentation?(state, observation)
      } catch is CancellationError { return }
      catch { if !stopped { onError(error) } }
    }
  }

  private func present(_ geometry: RadiusNativeBrowserGeometry) {
    guard !stopped, let observation = presentedObservation, let state = controller?.state else { return }
    do {
      let viewports = try RadiusNativeBrowserViewportProjection.make(geometry, state: state, observation: observation)
      let result = try session.present(viewports, from: observation, expecting: session.readViewportSnapshot())
      controller?.acknowledgeBrowserCardGeometry(geometry, succeeded: result.succeeded)
      // A receipt is diagnostics, never a replacement for the engine observation.
      onViewports?(viewports, result.receipt)
      guard result.succeeded || result.superseded else {
        throw RadiusNativeBrowserBindingError.commandFailed(result.receipt.command.status)
      }
    } catch {
      controller?.acknowledgeBrowserCardGeometry(geometry, succeeded: false)
      onError(error)
    }
  }

  func receive(_ intent: RadiusNativeShellIntent, envelope: RadiusNativeShellIntentEnvelope) {
    guard !stopped, commands[envelope.commandId] == nil else { return }
    // A leave/cancel must be able to dismiss an old presentation even when its
    // browser fence is now stale. It cannot mutate browser state.
    if case .leaveTab(let id) = intent {
      if let id = Int32(exactly: id) { hover.leave(id) }
      finish(envelope)
      return
    }
    guard commands.count < 64 else {
      finish(envelope, error: RadiusNativeBrowserBindingError.tooManyCommands); return
    }
    guard let shown = presentedObservation, let state = presentation,
      envelope.isCurrent(in: state) else {
      finish(envelope, error: RadiusNativeBrowserBindingError.stalePresentation); return
    }
    if case .hoverTab(let id, let anchor) = intent {
      do {
        guard let id = Int32(exactly: id) else { throw RadiusNativeHoverError.invalidSource }
        let source = try hoverSource(id, envelope: envelope)
        guard source.anchor == anchor else { throw RadiusNativeHoverError.invalidSource }
        hover.enter(source)
        finish(envelope)
      } catch { finish(envelope, error: error) }
      return
    }
    // Pointer press, commands, menus and layout changes cancel pending hover
    // preparation, split dwell and the actual native panel synchronously.
    hover.hide(resetDelay: intent.action == .activateTab || intent.action == .focusSplitCell)
    commands[envelope.commandId] = Task { @MainActor [weak self] in
      guard let self else { return }
      defer { self.commands.removeValue(forKey: envelope.commandId) }
      do {
        try Task.checkCancellation()
        let accepted = try await self.dispatch(intent, envelope: envelope, shown: shown)
        if !self.stopped { self.finish(envelope, accepted: accepted) }
      } catch { if !self.stopped { self.finish(envelope, error: error) } }
    }
  }

  private func hoverSource(_ id: Int32,
                           envelope: RadiusNativeShellIntentEnvelope? = nil) throws -> RadiusNativeHoverSource {
    guard let shown = presentedObservation, let state = presentation,
      let anchor = controller?.nativeHoverAnchor(for: id) else { throw RadiusNativeHoverError.invalidSource }
    return try .make(tabID: id, observation: shown, anchor: anchor,
      envelope: envelope ?? .init(sourceRevision: state.revision, sourceNativeRevision: state.nativeRevision,
        sourceNativeLayoutRevision: state.nativeLayoutRevision, shellId: state.shellId))
  }

  // Internal for dispatcher conformance tests; receive() remains the UI fence.
  func dispatch(_ intent: RadiusNativeShellIntent, envelope: RadiusNativeShellIntentEnvelope,
                        shown: NativeBrowserWindowObservation) async throws -> NativeBrowserSnapshot? {
    func target(_ value: Int, cell: String? = nil, active: Bool = false) throws -> Int32 {
      guard let id = Int32(exactly: value), shown.catalog.tabs.contains(where: { $0.webContentsID == id }),
        !active || shown.snapshot.activeWebContentsID == id,
        cell == nil || shown.layout.nodes.contains(where: {
          $0.webContentsID == id && RadiusNativeBrowserProjection.viewKey($0.id) == cell
        }) else { throw RadiusNativeBrowserBindingError.stalePresentation }
      return id
    }
    func accepted(_ result: NativeBrowserCommandOutcome) throws -> NativeBrowserSnapshot? {
      guard result.succeeded else { throw RadiusNativeBrowserBindingError.commandFailed(result.status) }
      return result.snapshot
    }
    if let command = try RadiusNativeTabCommandMutation(intent, from: shown) {
      return try accepted(await command.execute(in: session))
    }
    switch intent {
    case .activateTab(let id): return try accepted(session.activate(target(id), from: shown))
    case .focusSplitCell(let id, let cell): return try accepted(session.activate(target(id, cell: cell), from: shown))
    case .closeTab(let id): return try accepted(await session.closeTab(target(id), from: shown))
    case .closeSplitCell(let id, let cell): return try accepted(await session.closeTab(target(id, cell: cell), from: shown))
    case .newTab:
      let activeID = Int(shown.snapshot.activeWebContentsID)
      let group = presentation?.tabGroups.first { $0.tabIds.contains(activeID) }
      return try accepted(createTab(inGroup: group?.id, from: shown).command)
    case .tabCommand(let id, .newTabRight, _):
      return try accepted(createTab(after:target(id),from:shown).command)
    case .tabCommand(let id, .duplicate, _):
      return try accepted(duplicateTab(target(id),from:shown).command)
    case .groupCommand(let key, .newTabInGroup, _):
      return try accepted(createTab(inGroup:key,from:shown).command)
    case .tabCommand(let id, .newGroup, let value):
      guard let presentation else {throw RadiusNativeBrowserBindingError.stalePresentation}
      let title = value ?? "Group \(presentation.tabGroups.count + 1)"
      return try accepted(session.createGroup([target(id)],properties:.init(title:title),from:shown).command)
    case .groupCommand(let key, .toggleCollapsed, _):
      let group = try RadiusNativeGroupIdentity.resolve(key,shown:shown,groupIDs:product.groupIDs)
      return try accepted(session.updateGroup(group.nativeGroupID!,
        properties:.init(collapsed: !group.collapsed),from:shown))
    case .groupCommand(let key, .renameGroup, let value):
      _ = try RadiusNativeGroupIdentity.resolve(key,shown:shown,groupIDs:product.groupIDs)
      guard value != nil else {
        throw RadiusNativeBrowserBindingError.invalidPresentation("Rename requires a submitted title")
      }
      // Explicit submission is product intent even when the text is unchanged:
      // the product transaction fences automatic naming, then performs the sole
      // native update. Preserve its envelope and normal product acknowledgement;
      // do not replay the write here or invent an accepted native revision.
      try await productIntent(intent, envelope, shown)
      return nil
    case .reorderTab(let id, let ids, let anchor, let group, let groupIndex, let pinned, let tileIndex, let position, _):
      guard let presentation else { throw RadiusNativeBrowserBindingError.stalePresentation }
      if group != nil || (!pinned && shown.catalog.tabs.first(where: {Int($0.webContentsID) == id})?.group != nil) {
        let placement = try RadiusNativeGroupPlacement.make(tabID:id,ids:ids,targetID:anchor,
          targetGroup:group,groupIndex:groupIndex,targetPinned:pinned,position:position,
          shown:shown,presentation:presentation,groupIDs:product.groupIDs)
        let result = try session.moveToGroup(placement.id,group:placement.group,at:placement.index,from:shown)
        onGroupMove?(placement.id,placement.group,placement.index,shown,result)
        return try accepted(result)
      }
      if let source = shown.catalog.tabs.first(where: { Int($0.webContentsID) == id }),
         source.flags.contains(.pinned) != pinned {
        let placement = try RadiusNativePinPlacement.make(tabID: id, ids: ids, targetID: anchor,
          targetGroup: group, pinned: pinned, tileIndex: tileIndex, position: position, shown: shown)
        return try accepted(session.setPinned(placement.id, pinned: pinned, at: placement.index, from: shown))
      }
      let placement = try RadiusNativeReorderPlacement.make(tabID: id, ids: ids, targetID: anchor,
        targetGroup: group, targetPinned: pinned, position: position,
        shown: shown, presentation: presentation)
      return try accepted(session.reorder(placement.ids, to: placement.index, from: shown))
    case .navigateBack(let id), .navigateForward(let id), .reloadActiveTab(let id):
      _ = try target(id, active: true)
      let action: NativeBrowserNavigationAction
      switch intent {
      case .navigateBack: action = .back
      case .navigateForward: action = .forward
      default: action = shown.activeNavigation?.flags.contains(.loading) == true ? .stop : .reload(ignoreCache: false)
      }
      let receipt = try await session.navigate(action, from: shown)
      guard receipt.status == 0 else { throw RadiusNativeBrowserBindingError.commandFailed(receipt.status) }
      return receipt.snapshot
    case .focusAddress(let id):
      _ = try target(id, active: true)
      _ = try accepted(session.blurPage(from: shown).command)
      try await productIntent(intent, envelope, shown)
      return nil
    case .resizeSidebar, .setSidebarCollapsed:
      // AppKit already owns, persists and lays out these preferences before
      // emitting its compatibility notification. Native geometry has reached
      // the viewport owner directly; no renderer reservation relay is needed.
      return nil
    default:
      // Project/chat/menu/drag transitions/restore are explicit integration work.
      // Their handler must perform the action or throw; there is no no-op default.
      try await productIntent(intent, envelope, shown)
      return nil
    }
  }

  private func finish(_ envelope: RadiusNativeShellIntentEnvelope,
                      accepted: NativeBrowserSnapshot? = nil, error: (any Error)? = nil) {
    _ = controller?.acknowledge(commandResult: .init(shellId: envelope.shellId, commandId: envelope.commandId,
      sourceRevision: envelope.sourceRevision, sourceNativeRevision: envelope.sourceNativeRevision,
      sourceNativeLayoutRevision: envelope.sourceNativeLayoutRevision,
      status: error == nil ? .accepted : .failed,
      acceptedRevision: accepted.flatMap { Int(exactly: $0.modelRevision) },
      acceptedLayoutRevision: accepted.flatMap { Int(exactly: $0.layoutRevision) },
      message: error.map { String(describing: $0) }))
    if let error { onError(error) }
  }

  public func shutdown(persistence policy: NativeBrowserPersistenceShutdownPolicy = .flushAndKeep) async throws {
    if let shutdownTask {
      if policy == .discardPending {
        try await session.shutdown(persistence:.discardPending)
        do { try await shutdownTask.value }
        catch { if session.phase != .stopped { throw error } }
        return
      }
      return try await shutdownTask.value
    }
    stopped = true
    let hover = self.hover
    pending = nil; presentedObservation = nil
    projectionTask?.cancel(); projectionWorker?.cancel()
    session.onObservation = nil
    let commands = Array(commands.values)
    for command in commands { command.cancel() }
    controller?.detach(); controller = nil
    let projection = projectionTask
    let task = Task { @MainActor [session] in
      await hover.shutdown()
      let result: Result<Void,any Error>
      do { try await session.shutdown(persistence:policy); result = .success(()) }
      catch { result = .failure(error) }
      for command in commands { await command.value }
      await projection?.value
      try result.get()
    }
    shutdownTask = task
    do { try await task.value; shutdownTask = nil }
    catch { shutdownTask = nil; throw error }
  }
}
